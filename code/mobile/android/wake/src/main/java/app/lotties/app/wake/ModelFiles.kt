package app.lotties.app.wake

import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.security.MessageDigest
import java.util.zip.ZipInputStream
import org.json.JSONObject

/*
 * The speech model on the phone (docs/design/51-wake-word.md section 2.5, owner answer Q10): downloaded on opt-in from
 * the Lotties web origin, resumable, checked against the pinned size and SHA-256 before anything is unpacked, unpacked
 * with a path check into a temporary folder and moved into place in one rename, so a half-installed model never exists.
 * Pure JVM file code (java.io, java.util.zip), unit-tested; the HTTP part is in ModelStore.
 */

enum class ModelProblem(val wire: String) {
    NOT_PINNED("not_pinned"),
    NETWORK("network"),
    HTTP("http"),
    SIZE("size"),
    CHECKSUM("checksum"),
    UNZIP("unzip"),
    STORAGE("storage"),
    LOAD("load"),
}

class ModelException(val problem: ModelProblem, message: String, cause: Throwable? = null) : IOException(message, cause)

object ModelIntegrity {
    fun hex(bytes: ByteArray): String = bytes.joinToString("") { "%02x".format(it) }

    fun sha256Hex(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        FileInputStream(file).use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val read = input.read(buffer)
                if (read < 0) break
                digest.update(buffer, 0, read)
            }
        }
        return hex(digest.digest())
    }

    /** The problem with a downloaded file against the pin, or null when it is the pinned file. */
    fun check(file: File, pin: ModelPin): ModelProblem? {
        val sha = pin.sha256 ?: return ModelProblem.NOT_PINNED
        if (!file.isFile || file.length() != pin.bytes) return ModelProblem.SIZE
        return if (sha256Hex(file) == sha) null else ModelProblem.CHECKSUM
    }
}

/** How to continue a download from what is already on disk. */
object DownloadPlan {
    /** The byte to ask for next (0: from the start); a part larger than the pin starts over. */
    fun resumeFrom(partBytes: Long, pinnedBytes: Long): Long = if (partBytes in 1 until pinnedBytes) partBytes else 0L

    /** `Content-Range: bytes <start>-<end>/<total>` as (start, total); null when it is not that form. */
    fun contentRange(header: String?): Pair<Long, Long>? {
        val match = Regex("^bytes (\\d+)-(\\d+)/(\\d+)$").find(header?.trim() ?: return null) ?: return null
        val (start, end, total) = match.destructured
        val s = start.toLongOrNull() ?: return null
        val e = end.toLongOrNull() ?: return null
        val t = total.toLongOrNull() ?: return null
        return if (s <= e && e < t) s to t else null
    }
}

object SafeUnzip {
    /**
     * Unpacks `zip` into `dest` (created; must not exist). Refuses absolute paths, `..`, more than `maxEntries` entries
     * or more than `maxBytes` unpacked (ModelException UNZIP); `dest` is removed on any failure. Returns every file
     * written, by its path inside `dest`, with its size and SHA-256 (ModelInstall keeps them to re-check later).
     */
    fun extract(
        zip: File,
        dest: File,
        maxEntries: Int = 4_000,
        maxBytes: Long = 400L * 1024 * 1024,
    ): Map<String, Pair<Long, String>> {
        if (dest.exists()) throw ModelException(ModelProblem.STORAGE, "destination exists")
        if (!dest.mkdirs()) throw ModelException(ModelProblem.STORAGE, "cannot create destination")
        val root = dest.canonicalFile
        val written = linkedMapOf<String, Pair<Long, String>>()
        try {
            var entries = 0
            var total = 0L
            ZipInputStream(FileInputStream(zip).buffered()).use { input ->
                val buffer = ByteArray(64 * 1024)
                while (true) {
                    val entry = input.nextEntry ?: break
                    entries++
                    if (entries > maxEntries) throw ModelException(ModelProblem.UNZIP, "too many entries")
                    val name = entry.name.replace('\\', '/')
                    if (name.startsWith("/") || name.split('/').any { it == ".." } || name.contains(':')) {
                        throw ModelException(ModelProblem.UNZIP, "unsafe path")
                    }
                    val target = File(root, name).canonicalFile
                    if (!target.path.startsWith(root.path + File.separator)) {
                        throw ModelException(ModelProblem.UNZIP, "unsafe path")
                    }
                    if (entry.isDirectory) {
                        target.mkdirs()
                        continue
                    }
                    target.parentFile?.mkdirs()
                    val digest = MessageDigest.getInstance("SHA-256")
                    var size = 0L
                    FileOutputStream(target).use { output ->
                        while (true) {
                            val read = input.read(buffer)
                            if (read < 0) break
                            total += read
                            size += read
                            if (total > maxBytes) throw ModelException(ModelProblem.UNZIP, "too large")
                            digest.update(buffer, 0, read)
                            output.write(buffer, 0, read)
                        }
                    }
                    written[target.relativeTo(root).invariantSeparatorsPath] = size to ModelIntegrity.hex(digest.digest())
                }
            }
            if (entries == 0) throw ModelException(ModelProblem.UNZIP, "empty archive")
            return written
        } catch (error: ModelException) {
            dest.deleteRecursively()
            throw error
        } catch (error: Exception) {
            dest.deleteRecursively()
            throw ModelException(ModelProblem.UNZIP, "damaged archive")
        }
    }
}

/**
 * The installed models: `<root>/model-<12 hex of the SHA-256>/` per pin, holding the archive's single top folder or its
 * files, with `model-<12 hex>.files.json` (the install manifest) and, while downloading, `download-<12 hex>.part`.
 * Several pins coexist (one per wake language, design 51 section 16.9): an install removes only what belongs to no pin
 * of the build (an older pin, a leftover), and a delete removes one pin or all.
 */
object ModelInstall {
    /** Where Vosk loads the installed pin from, or null when this pin is not installed. */
    fun modelDir(root: File, pin: ModelPin): File? {
        val folder = File(root, pin.installFolder() ?: return null)
        if (!folder.isDirectory) return null
        return contentRoot(folder)
    }

    /** The partial download of `pin` (resumable), or null when it is not pinned. */
    fun partFile(root: File, pin: ModelPin): File? = pin.sha256?.take(12)?.let { File(root, "$PART_PREFIX$it$PART_SUFFIX") }

    /**
     * Installs a checked archive: unpacks it next to its final place, then renames it into place (atomic on one file
     * system) and removes leftovers and the folders of pins that are not in `keep` (the build's pins; `pin` is always
     * kept). The archive is deleted afterwards.
     */
    fun install(zip: File, root: File, pin: ModelPin, keep: List<ModelPin> = listOf(pin)): File {
        val folderName = pin.installFolder() ?: throw ModelException(ModelProblem.NOT_PINNED, "not pinned")
        if (!root.isDirectory && !root.mkdirs()) throw ModelException(ModelProblem.STORAGE, "no model folder")
        val staging = File(root, "$STAGING_PREFIX${System.nanoTime()}")
        val files = SafeUnzip.extract(zip, staging)
        val target = File(root, folderName)
        val manifest = File(root, "$folderName$MANIFEST_SUFFIX")
        if (target.exists()) target.deleteRecursively()
        manifest.delete()
        if (!staging.renameTo(target)) {
            staging.deleteRecursively()
            throw ModelException(ModelProblem.STORAGE, "cannot move the model into place")
        }
        val list = JSONObject()
        files.forEach { (path, entry) -> list.put(path, JSONObject().put("bytes", entry.first).put("sha256", entry.second)) }
        manifest.writeText(JSONObject().put("version", 1).put("files", list).toString())
        zip.delete()
        val kept = (keep + pin).flatMap { kept ->
            val name = kept.installFolder() ?: return@flatMap emptyList()
            listOfNotNull(name, "$name$MANIFEST_SUFFIX", partFile(root, kept)?.name)
        }.toSet()
        root.listFiles()?.filter { it.name !in kept && ours(it.name) }?.forEach { it.deleteRecursively() }
        return contentRoot(target)
    }

    /**
     * Whether the installed files are still the ones unpacked from the pinned archive (sizes and SHA-256 of the
     * install manifest). False also when the manifest is missing or damaged: then the model cannot be trusted.
     */
    fun verify(root: File, pin: ModelPin): Boolean {
        val folderName = pin.installFolder() ?: return false
        val folder = File(root, folderName)
        val manifest = File(root, "$folderName$MANIFEST_SUFFIX")
        if (!folder.isDirectory || !manifest.isFile) return false
        return runCatching {
            val files = JSONObject(manifest.readText()).getJSONObject("files")
            val names = files.keys().asSequence().toList()
            names.isNotEmpty() && names.all { path ->
                val entry = files.getJSONObject(path)
                val file = File(folder, path)
                file.isFile && file.length() == entry.getLong("bytes") &&
                    ModelIntegrity.sha256Hex(file) == entry.getString("sha256")
            }
        }.getOrDefault(false)
    }

    /** One pin's model: its folder, its install manifest and its partial download. Other pins stay. */
    fun delete(root: File, pin: ModelPin) {
        val folderName = pin.installFolder() ?: return
        File(root, folderName).deleteRecursively()
        File(root, "$folderName$MANIFEST_SUFFIX").delete()
        partFile(root, pin)?.delete()
    }

    /** Everything the models left on the phone: installed pins, partial downloads, staging folders. */
    fun deleteAll(root: File) {
        root.listFiles()?.filter { ours(it.name) }?.forEach { it.deleteRecursively() }
    }

    /** A file or folder of the model store (never the last-state file). */
    private fun ours(name: String): Boolean =
        name.startsWith("model-") || name.startsWith(STAGING_PREFIX) || name.startsWith(PART_PREFIX) || name == LEGACY_PART

    /** Model archives hold one top folder (vosk-model-small-pt-0.3/); Vosk wants that folder. */
    private fun contentRoot(folder: File): File {
        val children = folder.listFiles().orEmpty()
        return if (children.size == 1 && children[0].isDirectory) children[0] else folder
    }

    const val PART_PREFIX = "download-"
    /** The single partial download of the builds with one language (removed like any leftover). */
    const val LEGACY_PART = "download.part"
    const val PART_SUFFIX = ".part"
    const val STAGING_PREFIX = "staging-"
    const val MANIFEST_SUFFIX = ".files.json"
}
