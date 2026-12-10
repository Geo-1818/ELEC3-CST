export const fishCategoryDefinitions = [
  ["Freshwater Fish", "Fish species primarily associated with freshwater habitats."],
  ["Brackishwater Fish", "Fish species commonly raised in brackish coastal waters."],
  ["Saltwater Fish", "Fish species that live in marine waters."]
];

const fishCategoryBySpecies = {
  Bangus: "Brackishwater Fish",
  Tilapia: "Freshwater Fish",
  Galunggong: "Saltwater Fish",
  Tamban: "Saltwater Fish",
  "Dalagang Bukid": "Saltwater Fish",
  Hasang: "Saltwater Fish"
};

export function fishCategoryForProduct(productName) {
  const name = String(productName || "").trim().toLowerCase();
  const species = Object.keys(fishCategoryBySpecies)
    .find((candidate) => name === candidate.toLowerCase() || name.startsWith(`${candidate.toLowerCase()} `));
  return species ? fishCategoryBySpecies[species] : null;
}
