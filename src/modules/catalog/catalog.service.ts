import { DEFAULT_NICHES, DEFAULT_SERVICE_CATEGORIES, INDIAN_STATES, LANGUAGES } from './catalog.constants';
import { NicheModel, ServiceCategoryModel } from './catalog.models';

/**
 * Inserts the default niches and service categories that are missing.
 * Never overwrites rows, so admin edits (renames, price limits, deactivation) survive restarts.
 */
export async function ensureCatalogSeeded(): Promise<void> {
  await NicheModel.bulkWrite(
    DEFAULT_NICHES.map(([slug, name], index) => ({
      updateOne: {
        filter: { slug },
        update: { $setOnInsert: { slug, name, active: true, sortOrder: (index + 1) * 10 } },
        upsert: true,
      },
    })),
  );
  await ServiceCategoryModel.bulkWrite(
    DEFAULT_SERVICE_CATEGORIES.map((category, index) => ({
      updateOne: {
        filter: { slug: category.slug },
        update: { $setOnInsert: { ...category, active: true, sortOrder: (index + 1) * 10 } },
        upsert: true,
      },
    })),
  );
  // Categories created before requiresPosting existed: set it once from the defaults
  await ServiceCategoryModel.bulkWrite(
    DEFAULT_SERVICE_CATEGORIES.map((category) => ({
      updateOne: {
        filter: { slug: category.slug, requiresPosting: { $exists: false } },
        update: { $set: { requiresPosting: category.requiresPosting ?? true } },
      },
    })),
  );
}

/** Public catalog used by the profile editor and service menu. Only active entries. */
export async function getPublicCatalog() {
  const [niches, serviceCategories] = await Promise.all([
    NicheModel.find({ active: true }).sort({ sortOrder: 1, name: 1 }),
    ServiceCategoryModel.find({ active: true }).sort({ sortOrder: 1, name: 1 }),
  ]);
  return {
    niches: niches.map((n) => ({ id: String(n._id), slug: n.slug, name: n.name })),
    serviceCategories: serviceCategories.map((c) => ({
      id: String(c._id),
      slug: c.slug,
      name: c.name,
      description: c.description,
      minPricePaise: c.minPricePaise,
      maxPricePaise: c.maxPricePaise,
      requiresPosting: c.requiresPosting !== false,
    })),
    languages: LANGUAGES,
    states: INDIAN_STATES,
  };
}
