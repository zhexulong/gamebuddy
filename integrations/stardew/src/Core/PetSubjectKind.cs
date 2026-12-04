using System;
using System.Collections.Generic;

namespace GameBuddy.Stardew.Core;

/// <summary>
/// The two kinds of creature the published action `pet_animal` lands on, as the row's own `kind` word, and the two id
/// prefixes those kinds are addressed by.
///
/// <para>
/// WHY THIS TYPE EXISTS. The act was two actions (`pet_animal`, `pet_farm_animal`) over two target families
/// (`petTargets`, `farmAnimalPetTargets`), so the caller had to answer a question only the world can: which engine class
/// is standing on the tile it means to pet. `Pet` and `FarmAnimal` share the word "pet" and nothing else - different
/// collections (`location.characters` vs `location.animals`), different native seams (`Pet.checkAction` vs
/// `FarmAnimal.pet`), different day markers (`lastPetDay` vs `wasPet`) and different amounts (friendship vs the
/// auto-petter's reduced amount) - so ONE action needs the row to say which seam answers it. That is what
/// <see cref="Pet"/> and <see cref="FarmAnimal"/> are.
/// </para>
/// </summary>
public static class PetSubjectKind
{
    /// <summary>A household `Pet` (cat or dog), petted through `Pet.checkAction`.</summary>
    public const string Pet = "pet";

    /// <summary>A barn/coop `FarmAnimal` (cow, chicken, sheep, pig, duck, rabbit, dinosaur), petted through `FarmAnimal.pet`.</summary>
    public const string FarmAnimal = "farm_animal";

    /// <summary>The two words, in the order `petTargets` publishes them: the household pet first.</summary>
    public static readonly IReadOnlyList<string> Published = new[] { Pet, FarmAnimal };

    /// <summary>
    /// The prefix every household-pet target id carries, shared by the builder and the reader in
    /// <c>RequestLocalPetAnimal</c> so the two cannot disagree about which seam an id names.
    /// </summary>
    public const string PetTargetIdPrefix = "pet_";

    /// <summary>The prefix every farm-animal target id carries, for the same reason.</summary>
    public const string FarmAnimalTargetIdPrefix = "farm_animal_";

    /// <summary>
    /// Which of the two seams the caller's id names. A published id is the only way in - the mod re-derives the creature
    /// from the live world by re-building the id - so the prefix is the family the caller read the row from, not free text
    /// the caller may choose. An id naming neither prefix routes to the household seam, which refuses it
    /// `pet_target_gone`: there is no third kind to guess at.
    /// </summary>
    public static bool IsFarmAnimalTarget(string? expectedTargetId) =>
        expectedTargetId is not null
        && expectedTargetId.StartsWith(FarmAnimalTargetIdPrefix, StringComparison.Ordinal);
}
