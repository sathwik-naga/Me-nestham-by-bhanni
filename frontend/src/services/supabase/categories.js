import { api } from "../api";
import { deduplicatedFetch, clearApiCache } from "../../utils/performance";
import { normalizeCategories } from "../../utils/imageOptimizer";

export async function getCategories(forceRefresh = false) {
  if (forceRefresh) {
    clearApiCache();
  }

  const categories = await deduplicatedFetch(
    "/categories",
    async () => {
      const result = await api.get("/categories");
      const raw = result?.data?.categories || [];
      return normalizeCategories(raw);
    },
    forceRefresh ? 0 : 30000
  );

  try {
    if (Array.isArray(categories) && categories.length > 0 && typeof window !== "undefined" && window.localStorage) {
      localStorage.setItem("mn_categories", JSON.stringify(categories));
    }
  } catch (err) {
    console.warn("Could not sync categories to localStorage", err);
  }

  return categories;
}

export async function createCategory(categoryData) {
  clearApiCache();
  const result = await api.post("/categories", categoryData);
  clearApiCache();
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("mn_categories_updated"));
  }
  return result.data.category;
}

export async function updateCategory(id, categoryData) {
  clearApiCache();
  const result = await api.put(`/categories/${id}`, categoryData);
  clearApiCache();
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("mn_categories_updated"));
  }
  return result.data.category;
}

export async function deleteCategory(id) {
  clearApiCache();
  await api.delete(`/categories/${id}`);
  clearApiCache();
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("mn_categories_updated"));
  }
}
