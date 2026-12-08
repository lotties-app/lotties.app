using System.Globalization;
using System.Text;

namespace Lotties.Domain.VoicePhrases;

/// <summary>
/// The text forms of a voice phrase (docs/design/53-voice-synonym-catalog.md sections 2.2 and 4.1), the C# port of
/// <c>phraseWords.ts</c> <c>phraseKey</c>, pinned by the shared vectors (<c>voicePhraseVectors.json</c> <c>keys</c>):
/// <see cref="Key"/> is NFC, lower case, split on single spaces with the empty words dropped, the slot <c>{amount}</c> as
/// <c>#</c> and every other word in NFD with its marks removed. Phrases are letters only, so the TypeScript-only steps
/// (English contractions, clock times) never apply.
/// </summary>
public static class VoicePhraseText
{
    /// <summary>The one variable part a bottle phrase may hold.</summary>
    public const string AmountSlot = "{amount}";

    /// <summary>The slot in a key.</summary>
    public const string AmountKey = "#";

    /// <summary>The normalized key of a phrase (the <c>phrase_key</c> column and the duplicate check).</summary>
    public static string Key(string phrase)
    {
        ArgumentNullException.ThrowIfNull(phrase);
        var words = Lower(Nfc(phrase)).Split(' ', StringSplitOptions.RemoveEmptyEntries).Select(KeyWord);
        return string.Join(' ', words);
    }

    /// <summary>The key's words (an empty phrase has none).</summary>
    public static IReadOnlyList<string> KeyWords(string phrase) => Key(phrase).Split(' ', StringSplitOptions.RemoveEmptyEntries);

    /// <summary>Whether <paramref name="text"/> is in Unicode NFC (text that is not valid UTF-16 never is).</summary>
    public static bool IsNfc(string text)
    {
        ArgumentNullException.ThrowIfNull(text);
        try
        {
            return text.IsNormalized(NormalizationForm.FormC);
        }
        catch (ArgumentException)
        {
            return false;
        }
    }

    /// <summary>Lower case as JavaScript's <c>toLowerCase</c> gives it for the letters a phrase may hold.</summary>
    public static string Lower(string text)
    {
        ArgumentNullException.ThrowIfNull(text);
        return text.ToLowerInvariant();
    }

    private static string KeyWord(string word) => word == AmountSlot ? AmountKey : WithoutMarks(word);

    private static string WithoutMarks(string word)
    {
        var decomposed = Normalize(word, NormalizationForm.FormD);
        var kept = new StringBuilder(decomposed.Length);
        foreach (var rune in decomposed.EnumerateRunes().Where(rune => !IsMark(rune)))
        {
            kept.Append(rune.ToString());
        }

        return kept.ToString();
    }

    private static bool IsMark(Rune rune) =>
        Rune.GetUnicodeCategory(rune) is UnicodeCategory.NonSpacingMark or UnicodeCategory.SpacingCombiningMark or UnicodeCategory.EnclosingMark;

    private static string Nfc(string text) => Normalize(text, NormalizationForm.FormC);

    /// <summary>Text that is not valid UTF-16 (a lone surrogate) is left as it is: it never passes the letters check anyway.</summary>
    private static string Normalize(string text, NormalizationForm form)
    {
        try
        {
            return text.Normalize(form);
        }
        catch (ArgumentException)
        {
            return text;
        }
    }
}
