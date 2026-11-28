using System.Text.Json.Serialization;
using Lotties.Domain.Formulas;

namespace Lotties.Application.Formulas;

/// <summary>
/// Body of <c>PUT /api/v1/babies/{babyId}/formulas/{formulaId}</c>: the full editable state. <c>name</c> is required;
/// <c>isCurrent</c> and <c>archived</c> default to <c>false</c>. <c>updatedAt</c> is the client edit time (last write
/// wins, as for events). <c>labelLimitMinutes</c> (30-240 or <c>null</c> to clear) is the one field an absent member
/// keeps: app versions from before it never send it, so their edits must not erase what the family copied from the label.
/// </summary>
public sealed record UpsertFormulaRequest
{
    private readonly int? _labelLimitMinutes;

    public string? Name { get; init; }

    public string? Brand { get; init; }

    public string? Stage { get; init; }

    public string? Notes { get; init; }

    public DateOnly? StartedOn { get; init; }

    public bool IsCurrent { get; init; }

    public bool Archived { get; init; }

    public DateTimeOffset? UpdatedAt { get; init; }

    /// <summary>
    /// Minutes after the feeding starts, as written on the label (docs/design/50-bottle-limit.md); <c>null</c> clears it. Setting
    /// it (JSON <c>null</c> included) marks it sent (<see cref="HasLabelLimitMinutes"/>); a body without it keeps the stored value.
    /// </summary>
    public int? LabelLimitMinutes
    {
        get => _labelLimitMinutes;
        init
        {
            _labelLimitMinutes = value;
            HasLabelLimitMinutes = true;
        }
    }

    /// <summary>Whether the body carried <see cref="LabelLimitMinutes"/> (the JSON reader calls the setter only for a member it read).</summary>
    [JsonIgnore]
    public bool HasLabelLimitMinutes { get; private init; }

    /// <summary>
    /// The terms to store: the request's own, with the label value of <paramref name="stored"/> when the request left it out.
    /// Validates every rule; throws <see cref="Domain.Exceptions.DomainValidationException"/> naming the field.
    /// </summary>
    public FormulaTerms ToTerms(Formula? stored)
    {
        var terms = (FormulaTerms)this;
        return HasLabelLimitMinutes ? terms : terms.WithLabelLimitMinutes(stored?.LabelLimitMinutes);
    }

    /// <summary>Validates every rule; throws <see cref="Domain.Exceptions.DomainValidationException"/> naming the field.</summary>
    public static explicit operator FormulaTerms(UpsertFormulaRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);
        return FormulaTerms.Create(request.Name, request.Brand, request.Stage, request.Notes, request.StartedOn, request.IsCurrent, request.Archived, request.LabelLimitMinutes);
    }
}

/// <summary>A formula as stored.</summary>
public sealed record FormulaResponse
{
    public Guid Id { get; init; }

    public Guid BabyId { get; init; }

    public required string Name { get; init; }

    public string? Brand { get; init; }

    public string? Stage { get; init; }

    public string? Notes { get; init; }

    public DateOnly? StartedOn { get; init; }

    public bool IsCurrent { get; init; }

    public bool Archived { get; init; }

    /// <summary>Minutes after the feeding starts, as the family copied them from the label (additive); <c>null</c> = not entered.</summary>
    public int? LabelLimitMinutes { get; init; }

    public Guid CreatedBy { get; init; }

    public DateTimeOffset CreatedAt { get; init; }

    /// <summary>Server receive time of the last change; the delta cursor.</summary>
    public DateTimeOffset UpdatedAt { get; init; }

    /// <summary>Client edit time of the last applied change; decides conflicts.</summary>
    public DateTimeOffset ClientUpdatedAt { get; init; }

    public static implicit operator FormulaResponse(Formula formula)
    {
        ArgumentNullException.ThrowIfNull(formula);
        return new FormulaResponse
        {
            Id = formula.Id,
            BabyId = formula.BabyId,
            Name = formula.Name,
            Brand = formula.Brand,
            Stage = formula.Stage,
            Notes = formula.Notes,
            StartedOn = formula.StartedOn,
            IsCurrent = formula.IsCurrent,
            Archived = formula.IsArchived,
            LabelLimitMinutes = formula.LabelLimitMinutes,
            CreatedBy = formula.CreatedBy,
            CreatedAt = formula.CreatedAt,
            UpdatedAt = formula.UpdatedAt,
            ClientUpdatedAt = formula.ClientUpdatedAt,
        };
    }
}

/// <summary>The outcome of an upsert: the formula as stored, and whether this request created it.</summary>
public sealed record UpsertFormulaResult(FormulaResponse Formula, bool Created);
