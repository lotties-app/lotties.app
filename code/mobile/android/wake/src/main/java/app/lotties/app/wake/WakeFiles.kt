package app.lotties.app.wake

import android.content.Context
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/*
 * What the wake word mode keeps on the phone, all in the app's no-backup storage (docs/design/51-wake-word.md section
 * 2.5): the speech model (a public file, the same for everyone) and the last-state file (times and a reason code).
 * Never audio, never recognised text. Deleted on opt-out and sign-out (`deleteModel` of the plugin).
 */

/** The app-private folder of the wake word mode (excluded from backup: the app's backup is off anyway). */
fun wakeFolder(context: Context): File = File(context.noBackupFilesDir, "wake")

/**
 * Downloads, checks and installs one pinned model (one wake language) from the Lotties web origin. Blocking: run it on
 * a worker thread. The HTTP request carries nothing about the person (no cookie, no token, no account): it is an
 * ordinary static request. One store per pin; the pins of the build coexist on disk (`keep`).
 */
class ModelStore private constructor(context: Context, private val pin: ModelPin, private val keep: List<ModelPin>) {
    private val root = wakeFolder(context)

    @Volatile
    var receivedBytes: Long = 0
        private set

    @Volatile
    var downloading: Boolean = false
        private set

    @Volatile
    private var lastProblem: ModelProblem? = null

    fun modelDir(): File? = ModelInstall.modelDir(root, pin)

    fun status(): ModelStatus =
        when {
            pin.sha256 == null -> ModelStatus("problem", ModelProblem.NOT_PINNED, 0, pin.bytes)
            downloading -> ModelStatus("downloading", null, receivedBytes, pin.bytes)
            modelDir() != null -> ModelStatus("ready", null, pin.bytes, pin.bytes)
            lastProblem != null -> ModelStatus("problem", lastProblem, receivedBytes, pin.bytes)
            else -> ModelStatus("absent", null, ModelInstall.partFile(root, pin)?.length() ?: 0L, pin.bytes)
        }

    /**
     * Vosk could not load the installed model. Out of memory, or files that still match the install manifest, keep
     * the model (the problem is reported, nothing is deleted); only files that no longer match are deleted, so the
     * next prepare downloads them again. Returns whether it deleted the model.
     */
    fun loadFailed(cause: Throwable?): Boolean {
        lastProblem = ModelProblem.LOAD
        if (cause is OutOfMemoryError || ModelInstall.verify(root, pin)) return false
        ModelInstall.delete(root, pin)
        return true
    }

    /** `url` from ModelPin.downloadUrl. Returns the final status; never throws. */
    fun download(url: String, onProgress: (ModelStatus) -> Unit): ModelStatus {
        if (modelDir() != null) return status()
        downloading = true
        lastProblem = null
        try {
            if (!root.isDirectory && !root.mkdirs()) throw ModelException(ModelProblem.STORAGE, "no folder")
            val part = ModelInstall.partFile(root, pin) ?: throw ModelException(ModelProblem.NOT_PINNED, "not pinned")
            var resumed = DownloadPlan.resumeFrom(part.length(), pin.bytes) > 0
            var installed = false
            var attempt = 0
            while (!installed) {
                if (part.length() != pin.bytes) fetch(url, part, onProgress)
                val problem = ModelIntegrity.check(part, pin)
                if (problem == null) {
                    ModelInstall.install(part, root, pin, keep)
                    installed = true
                } else {
                    part.delete()
                    receivedBytes = 0
                    // A resumed file may have mixed two versions of the server's file: one fresh try, no more.
                    if (!resumed || attempt > 0) throw ModelException(problem, "the file is not the pinned model")
                    resumed = false
                    attempt++
                }
            }
        } catch (error: ModelException) {
            lastProblem = error.problem
        } catch (error: Exception) {
            lastProblem = ModelProblem.STORAGE
        } finally {
            downloading = false
        }
        return status()
    }

    /** This pin's model and partial download (the other languages' models stay). */
    fun delete() {
        lastProblem = null
        receivedBytes = 0
        ModelInstall.delete(root, pin)
    }

    private fun forget() {
        lastProblem = null
        receivedBytes = 0
    }

    private fun fetch(url: String, part: File, onProgress: (ModelStatus) -> Unit) {
        val from = DownloadPlan.resumeFrom(part.length(), pin.bytes)
        val connection =
            try {
                URL(url).openConnection() as HttpURLConnection
            } catch (error: IOException) {
                throw ModelException(ModelProblem.NETWORK, "no connection")
            }
        try {
            connection.connectTimeout = CONNECT_TIMEOUT_MS
            connection.readTimeout = READ_TIMEOUT_MS
            connection.useCaches = false
            // The bytes must be the file's own (byte ranges, size and SHA-256 are about the file, not an encoding).
            connection.setRequestProperty("Accept-Encoding", "identity")
            if (from > 0) connection.setRequestProperty("Range", "bytes=$from-")
            val code =
                try {
                    connection.responseCode
                } catch (error: IOException) {
                    throw ModelException(ModelProblem.NETWORK, "no answer")
                }
            val append =
                when {
                    from > 0 && code == HttpURLConnection.HTTP_PARTIAL -> {
                        val range = DownloadPlan.contentRange(connection.getHeaderField("Content-Range"))
                        if (range == null || range.first != from || range.second != pin.bytes) {
                            throw ModelException(ModelProblem.HTTP, "unexpected range")
                        }
                        true
                    }
                    code == HttpURLConnection.HTTP_OK -> {
                        val length = connection.contentLengthLong
                        if (length != -1L && length != pin.bytes) throw ModelException(ModelProblem.SIZE, "wrong size")
                        false
                    }
                    else -> throw ModelException(ModelProblem.HTTP, "status $code")
                }
            var received = if (append) from else 0L
            receivedBytes = received
            connection.inputStream.use { input ->
                FileOutputStream(part, append).use { output ->
                    val buffer = ByteArray(64 * 1024)
                    var reported = received
                    while (true) {
                        val read =
                            try {
                                input.read(buffer)
                            } catch (error: IOException) {
                                throw ModelException(ModelProblem.NETWORK, "interrupted")
                            }
                        if (read < 0) break
                        received += read
                        if (received > pin.bytes) throw ModelException(ModelProblem.SIZE, "too large")
                        output.write(buffer, 0, read)
                        receivedBytes = received
                        if (received - reported >= PROGRESS_STEP_BYTES) {
                            reported = received
                            onProgress(ModelStatus("downloading", null, received, pin.bytes))
                        }
                    }
                    output.fd.sync()
                }
            }
            if (received != pin.bytes) throw ModelException(ModelProblem.NETWORK, "incomplete")
        } finally {
            connection.disconnect()
        }
    }

    companion object {
        private const val CONNECT_TIMEOUT_MS = 15_000
        private const val READ_TIMEOUT_MS = 30_000
        private const val PROGRESS_STEP_BYTES = 512L * 1024

        private val instances = mutableMapOf<String, ModelStore>()

        /**
         * One store per pin and process: the plugin downloads, the service and the plugin read the same state. `keep`:
         * every pin of the build (an install never removes another language's model).
         */
        fun shared(context: Context, pin: ModelPin, keep: List<ModelPin>): ModelStore =
            synchronized(this) {
                val key = "${pin.name}-${pin.sha256}"
                instances.getOrPut(key) { ModelStore(context.applicationContext, pin, keep) }
            }

        /** Whether any language's model is downloading (one download at a time). */
        fun anyDownloading(): Boolean = synchronized(this) { instances.values.any(ModelStore::downloading) }

        /** Every language's model status, for `WakeStatus.models`. */
        fun statuses(context: Context, languages: Map<String, WakeLanguageData>): Map<String, ModelStatus> {
            val pins = WakeLanguages.pins(languages)
            return languages.mapValues { (_, data) -> shared(context, data.pin, pins).status() }
        }

        /** Deletes everything of every model (opt-out, sign-out): installs, partial downloads, staging folders. */
        fun deleteAll(context: Context) {
            synchronized(this) { instances.values.forEach { it.forget() } }
            ModelInstall.deleteAll(wakeFolder(context))
        }
    }
}

/** The last-state file (LastState): written atomically (a temporary file, then a rename). */
class LastStateFile(context: Context) {
    private val file = File(wakeFolder(context), "last-state.json")

    fun read(): LastState? = runCatching { if (file.isFile) LastState.decode(file.readText()) else null }.getOrNull()

    fun write(state: LastState) {
        runCatching {
            val folder = file.parentFile ?: return
            if (!folder.isDirectory) folder.mkdirs()
            val temporary = File(folder, "last-state.json.tmp")
            FileOutputStream(temporary).use { output ->
                output.write(state.encode().toByteArray(Charsets.UTF_8))
                output.fd.sync()
            }
            if (!temporary.renameTo(file)) temporary.delete()
        }
    }

    fun delete() {
        file.delete()
    }
}
