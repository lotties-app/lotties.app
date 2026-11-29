package app.lotties.app.wake

import java.util.Locale

/*
 * Language tags of a wake session (docs/design/51-wake-word.md sections 3.6 and 16.9). A session has one wake language
 * (`pt-BR` or `en`: it picks the config, the model, the strings) and one locale (the tag of the phone's own recogniser
 * and voice, `recognizerTag` of code/web/src/platform/speechLocale.ts: `pt-BR`, or English with a region such as
 * `en-GB`). The recogniser and the voice fall back the way the app's speech plugin does (app/.../speech/SpeechCodes
 * `resolveLanguage`): English regions stand in for each other, never Portuguese ones, never another primary language,
 * never a bare `en` (Android 13+ matches on-device languages exactly). Pure, JVM unit tests.
 */
object LanguageTags {
    private val REGION_TAG = Regex("^([a-z]{2,3})-([a-z]{2}|\\d{3})$")

    /** `pt_BR`, `PT-br` -> `pt-br` (comparison form). */
    fun normalize(tag: String): String = tag.trim().replace('_', '-').lowercase(Locale.ROOT)

    fun same(a: String, b: String): Boolean = normalize(a) == normalize(b)

    private fun primary(tag: String) = normalize(tag).substringBefore('-')

    private fun hasRegion(tag: String) = REGION_TAG.matches(normalize(tag))

    /** Display form: `en-gb` -> `en-GB`. */
    private fun canonical(tag: String): String {
        val match = REGION_TAG.matchEntire(normalize(tag)) ?: return tag.trim()
        return "${match.groupValues[1]}-${match.groupValues[2].uppercase(Locale.ROOT)}"
    }

    /**
     * The locale a session in `language` may use, in display form, or null when it does not fit: pt-BR sessions use
     * exactly `pt-BR`; English sessions an English tag with a region (`en-US`, `en-GB`, `en-001`), never bare `en`.
     */
    fun sessionLocale(language: String, locale: String): String? =
        when (language) {
            "pt-BR" -> if (same(locale, "pt-BR")) "pt-BR" else null
            "en" -> if (hasRegion(locale) && primary(locale) == "en") canonical(locale) else null
            else -> null
        }

    /** English regions tried after the exact tag and the device's region (SpeechCodes.PREFERRED_VARIANTS). */
    private val PREFERRED_VARIANTS = listOf("en-us", "en-gb")

    /**
     * The tags of `available` that may serve `requested`, best first: the exact tag; then, for English only, the
     * device's region, en-US, en-GB and any other English with a region, in the phone's order.
     */
    fun candidates(requested: String, deviceRegion: String?, available: List<String>): List<String> {
        val usable = available.filter(::hasRegion)
        val exact = usable.filter { same(it, requested) }
        val language = primary(requested)
        if (language != "en") return exact.distinctBy(::normalize)
        val variants = usable.filter { primary(it) == language }
        val region = deviceRegion?.takeIf { it.isNotBlank() }?.let { "$language-${it.lowercase(Locale.ROOT)}" }
        val preferred = (listOfNotNull(region) + PREFERRED_VARIANTS).flatMap { tag -> variants.filter { same(it, tag) } }
        return (exact + preferred + variants).distinctBy(::normalize)
    }

    /** The installed on-device recogniser language to ask for, or null when the phone has none that fits. */
    fun resolveInstalled(requested: String, deviceRegion: String?, installed: List<String>): String? =
        candidates(requested, deviceRegion, installed).firstOrNull()
}
