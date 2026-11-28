using Lotties.Domain.Babies;
using Lotties.Domain.Exceptions;
using Lotties.Domain.Formulas;

namespace Lotties.Domain.Tests.Babies;

/// <summary>The bottle limits a family sets (docs/design/50-bottle-limit.md) and a formula's label value: 30-240 minutes or none.</summary>
public sealed class BottleLimitsTests
{
    [Theory]
    [InlineData(null, null)]
    [InlineData(30, 240)]
    [InlineData(60, 120)]
    [InlineData(240, 30)]
    public void Create_KeepsValuesInBoundsAndNull(int? formula, int? breastMilk)
    {
        var limits = BottleLimits.Create(formula, breastMilk);

        Assert.Equal((formula, breastMilk), (limits.FormulaMinutes, limits.BreastMilkMinutes));
    }

    [Theory]
    [InlineData(29, null, "formulaLimitMinutes")]
    [InlineData(241, null, "formulaLimitMinutes")]
    [InlineData(null, 0, "breastMilkLimitMinutes")]
    [InlineData(60, 1000, "breastMilkLimitMinutes")]
    public void Create_OutOfBounds_ThrowsForTheField(int? formula, int? breastMilk, string field)
    {
        var exception = Assert.Throws<DomainValidationException>(() => BottleLimits.Create(formula, breastMilk));

        Assert.Equal(field, exception.Field);
    }

    [Fact]
    public void Baby_StartsWithTheDefaultsAndStoresWhatTheFamilySet()
    {
        var baby = Baby.Create("Lia", new DateOnly(2026, 1, 1), Guid.NewGuid(), TestClock.Now);
        var before = baby.BottleLimits;

        baby.UpdateBottleLimits(BottleLimits.Create(45, null));

        Assert.Equal(BottleLimits.Default, before);
        Assert.Equal(((short?)45, (short?)null), (baby.FormulaLimitMinutes, baby.BreastMilkLimitMinutes));
    }

    [Theory]
    [InlineData(29)]
    [InlineData(241)]
    public void FormulaTerms_LabelValueOutOfBounds_Throws(int minutes)
    {
        var exception = Assert.Throws<DomainValidationException>(() => FormulaTerms.Create("Nan", null, null, null, null, false, false, minutes));

        Assert.Equal("labelLimitMinutes", exception.Field);
    }

    [Fact]
    public void FormulaTerms_LabelValueTakesPartInEquality()
    {
        var plain = FormulaTerms.Create("Nan", null, null, null, null, false, false);

        Assert.NotEqual(plain, plain.WithLabelLimitMinutes(60));
        Assert.Equal(plain.WithLabelLimitMinutes(60), FormulaTerms.Create("Nan", null, null, null, null, false, false, 60));
    }
}
