package app.lotties.app.wake

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.FileOutputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/** The model's integrity check, resume plan, safe unzip and atomic install (design 51 section 2.5). */
class ModelFilesTest {
    @get:Rule
    val temp = TemporaryFolder()

    private fun zip(file: File, entries: Map<String, String>): File {
        ZipOutputStream(FileOutputStream(file)).use { out ->
            entries.forEach { (name, text) ->
                out.putNextEntry(ZipEntry(name))
                if (!name.endsWith("/")) out.write(text.toByteArray())
                out.closeEntry()
            }
        }
        return file
    }

    private fun pinFor(file: File) =
        ModelPin("vosk-model-small-pt-0.3", file.length(), "0".repeat(32), ModelIntegrity.sha256Hex(file), "Apache-2.0")

    @Test
    fun sha256IsTheStandardDigest() {
        val file = temp.newFile("abc").apply { writeText("abc") }
        assertEquals("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", ModelIntegrity.sha256Hex(file))
    }

    @Test
    fun onlyThePinnedSizeAndDigestPass() {
        val file = temp.newFile("model.zip").apply { writeText("model bytes") }
        val pin = pinFor(file)
        assertNull(ModelIntegrity.check(file, pin))
        assertEquals(ModelProblem.SIZE, ModelIntegrity.check(file, pin.copy(bytes = 3)))
        assertEquals(ModelProblem.CHECKSUM, ModelIntegrity.check(file, pin.copy(sha256 = "f".repeat(64))))
        assertEquals(ModelProblem.NOT_PINNED, ModelIntegrity.check(file, pin.copy(sha256 = null)))
        assertEquals(ModelProblem.SIZE, ModelIntegrity.check(File(temp.root, "absent"), pin))
    }

    @Test
    fun aDownloadResumesOnlyInsideThePinnedSize() {
        assertEquals(0L, DownloadPlan.resumeFrom(0, 100))
        assertEquals(40L, DownloadPlan.resumeFrom(40, 100))
        assertEquals(0L, DownloadPlan.resumeFrom(100, 100))
        assertEquals(0L, DownloadPlan.resumeFrom(150, 100))
        assertEquals(40L to 100L, DownloadPlan.contentRange("bytes 40-99/100"))
        assertNull(DownloadPlan.contentRange("bytes 40-99/*"))
        assertNull(DownloadPlan.contentRange("bytes 99-40/100"))
        assertNull(DownloadPlan.contentRange(null))
    }

    @Test
    fun unzipRefusesPathsOutsideTheFolder() {
        listOf("../evil.txt", "/abs.txt", "a/../../evil.txt", "C:evil.txt").forEach { name ->
            val archive = zip(temp.newFile(), mapOf("ok.txt" to "1", name to "2"))
            val dest = File(temp.root, "dest-${name.hashCode()}")
            try {
                SafeUnzip.extract(archive, dest)
                fail("accepted $name")
            } catch (error: ModelException) {
                assertEquals(ModelProblem.UNZIP, error.problem)
            }
            assertFalse(dest.exists())
        }
        assertFalse(File(temp.root.parentFile, "evil.txt").exists())
    }

    @Test
    fun unzipReportsEveryFileWithItsSizeAndDigest() {
        val archive = zip(temp.newFile(), mapOf("m/" to "", "m/a.txt" to "abc", "m/b/c.txt" to ""))
        val files = SafeUnzip.extract(archive, File(temp.root, "listed"))
        assertEquals(
            mapOf(
                "m/a.txt" to (3L to "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"),
                "m/b/c.txt" to (0L to "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
            ),
            files,
        )
    }

    @Test
    fun unzipRefusesTooManyOrTooLargeEntries() {
        val many = zip(temp.newFile(), (1..5).associate { "f$it.txt" to "x" })
        try {
            SafeUnzip.extract(many, File(temp.root, "many"), maxEntries = 4)
            fail("too many accepted")
        } catch (error: ModelException) {
            assertEquals(ModelProblem.UNZIP, error.problem)
        }
        val large = zip(temp.newFile(), mapOf("big.txt" to "y".repeat(2_000)))
        try {
            SafeUnzip.extract(large, File(temp.root, "large"), maxBytes = 1_000)
            fail("too large accepted")
        } catch (error: ModelException) {
            assertEquals(ModelProblem.UNZIP, error.problem)
        }
        val damaged = temp.newFile().apply { writeText("not a zip") }
        try {
            SafeUnzip.extract(damaged, File(temp.root, "damaged"))
            fail("damaged accepted")
        } catch (error: ModelException) {
            assertEquals(ModelProblem.UNZIP, error.problem)
        }
    }

    @Test
    fun installMovesTheModelIntoPlaceAndCleansUp() {
        val root = temp.newFolder("wake")
        val archive = zip(
            File(root, ModelInstall.PART_FILE),
            mapOf(
                "vosk-model-small-pt-0.3/" to "",
                "vosk-model-small-pt-0.3/am/final.mdl" to "acoustic",
                "vosk-model-small-pt-0.3/HCLr.fst" to "graph",
            ),
        )
        val pin = pinFor(archive)
        File(root, "model-000000000000").mkdirs()
        File(root, "staging-1").mkdirs()
        assertNull(ModelInstall.modelDir(root, pin))

        val model = ModelInstall.install(archive, root, pin)

        assertEquals(File(root, "${pin.installFolder()}/vosk-model-small-pt-0.3"), model)
        assertEquals("graph", File(model, "HCLr.fst").readText())
        assertEquals(model, ModelInstall.modelDir(root, pin))
        assertFalse(archive.exists())
        val manifest = "${pin.installFolder()}${ModelInstall.MANIFEST_SUFFIX}"
        assertEquals(setOf(pin.installFolder(), manifest), root.list()!!.toSet())

        // The files still match what was unpacked: a load failure must not delete them.
        assertTrue(ModelInstall.verify(root, pin))
        File(model, "HCLr.fst").writeText("graph!")
        assertFalse("a changed file", ModelInstall.verify(root, pin))
        File(model, "HCLr.fst").writeText("graph")
        assertTrue(ModelInstall.verify(root, pin))
        File(model, "am/final.mdl").delete()
        assertFalse("a missing file", ModelInstall.verify(root, pin))
        File(root, manifest).writeText("{}")
        assertFalse("a damaged manifest", ModelInstall.verify(root, pin))

        File(root, ModelInstall.PART_FILE).writeText("partial")
        File(root, "last-state.json").writeText("{}")
        ModelInstall.deleteAll(root)
        assertEquals(setOf("last-state.json"), root.list()!!.toSet())
        assertTrue(ModelInstall.modelDir(root, pin) == null)
    }
}
