package app.lotties.app.wake

import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.security.MessageDigest
import java.util.zip.ZipInputStream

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

class ModelException(val problem: ModelProblem, message: String) : IOException(message)

object ModelIntegrity {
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
        return digest.digest().joinToString("") { "%02x".format(it) }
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
     * or more than `maxBytes` unpacked (ModelException UNZIP); `dest` is removed on any failure.
     */
    fun extract(zip: File, dest: File, maxEntries: Int = 4_000, maxBytes: Long = 400L * 1024 * 1024) {
        if (dest.exists()) throw ModelException(ModelProblem.STORAGE, "destination exists")
        if (!dest.mkdirs()) throw ModelException(ModelProblem.STORAGE, "cannot create destination")
        val root = dest.canonicalFile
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
                    FileOutputStream(target).use { output ->
                        while (true) {
                            val read = input.read(buffer)
                            if (read < 0) break
                            total += read
                            if (total > maxBytes) throw ModelException(ModelProblem.UNZIP, "too large")
                            output.write(buffer, 0, read)
                        }
                    }
                }
            }
            if (entries == 0) throw ModelException(ModelProblem.UNZIP, "empty archive")
        } catch (error: ModelException) {
            dest.deleteRecursively()
            throw error
        } catch (error: Exception) {
            dest.deleteRecursively()
            throw ModelException(ModelProblem.UNZIP, "damaged archive")
        }
    }
}

/** The installed model: `<root>/model-<12 hex of the SHA-256>/`, holding the archive's single top folder or its files. */
object ModelInstall {
    /** Where Vosk loads the installed pin from, or null when this pin is not installed. */
    fun modelDir(root: File, pin: ModelPin): File? {
        val folder = File(root, pin.installFolder() ?: return null)
        if (!folder.isDirectory) return null
        return contentRoot(folder)
    }

    /**
     * Installs a checked archive: unpacks it next to its final place, then renames it into place (atomic on one file
     * system) and removes other pins' folders and leftovers. The archive is deleted afterwards.
     */
    fun install(zip: File, root: File, pin: ModelPin): File {
        val folderName = pin.installFolder() ?: throw ModelException(ModelProblem.NOT_PINNED, "not pinned")
        if (!root.isDirectory && !root.mkdirs()) throw ModelException(ModelProblem.STORAGE, "no model folder")
        val staging = File(root, "staging-${System.nanoTime()}")
        SafeUnzip.extract(zip, staging)
        val target = File(root, folderName)
        if (target.exists()) target.deleteRecursively()
        if (!staging.renameTo(target)) {
            staging.deleteRecursively()
            throw ModelException(ModelProblem.STORAGE, "cannot move the model into place")
        }
        zip.delete()
        root.listFiles()?.filter { it.name != folderName && (it.name.startsWith("model-") || it.name.startsWith("staging-")) }
            ?.forEach { it.deleteRecursively() }
        return contentRoot(target)
    }

    /** Everything the model left on the phone: installed pins, a partial download, staging folders. */
    fun deleteAll(root: File) {
        root.listFiles()?.filter { it.name.startsWith("model-") || it.name.startsWith("staging-") || it.name == PART_FILE }
            ?.forEach { it.deleteRecursively() }
    }

    /** Model archives hold one top folder (vosk-model-small-pt-0.3/); Vosk wants that folder. */
    private fun contentRoot(folder: File): File {
        val children = folder.listFiles().orEmpty()
        return if (children.size == 1 && children[0].isDirectory) children[0] else folder
    }

    const val PART_FILE = "download.part"
}
