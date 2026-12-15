import { mapProduct } from "./adapters";
import { api } from "../api";
import { deduplicatedFetch, clearApiCache } from "../../utils/performance";

export async function getProducts(forceRefresh = false) {
  if (forceRefresh) {
    clearApiCache();
  }

  const products = await deduplicatedFetch(
    "/products?limit=500",
    async () => {
      const result = await api.get("/products?limit=500");
      const rawList = result?.data?.products || [];
      return rawList.map(mapProduct);
    },
    forceRefresh ? 0 : 30000
  );

  try {
    if (Array.isArray(products) && products.length > 0 && typeof window !== "undefined" && window.localStorage) {
      localStorage.setItem("mn_products", JSON.stringify(products));
    }
  } catch (err) {
    console.warn("Could not sync products to localStorage", err);
  }

  return products;
}

export async function getProductByIdOrSlug(idOrSlug) {
  try {
    const result = await api.get(`/products/${idOrSlug}`);
    if (result?.data?.product) {
      return mapProduct(result.data.product);
    }
  } catch (err) {
    console.error(`Failed to fetch product details for ${idOrSlug}:`, err);
  }
  return null;
}

export async function createProduct(productData) {
  clearApiCache();
  const result = await api.post("/products", productData);
  const mapped = mapProduct(result.data.product);
  clearApiCache();

  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("mn_products_updated", { detail: mapped }));
  }

  return mapped;
}

export async function updateProduct(id, productData) {
  clearApiCache();
  const result = await api.put(`/products/${id}`, productData);
  const mapped = mapProduct(result.data.product);
  clearApiCache();

  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("mn_products_updated", { detail: mapped }));
  }

  return mapped;
}

export async function deleteProduct(id) {
  clearApiCache();
  await api.delete(`/products/${id}`);
  clearApiCache();

  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("mn_products_updated", { detail: { id, deleted: true } }));
  }
}

export async function getSectionOrders() {
  try {
    const res = await api.get("/products/section-orders");
    if (res?.data) {
      return res.data;
    }
  } catch (err) {
    console.warn("Failed to load section orders from API:", err);
  }
  return { newArrivals: [], bestsellers: [] };
}

export async function saveSectionOrder(section, order) {
  clearApiCache();
  const res = await api.put(`/products/section-orders/${section}`, { order });
  clearApiCache();
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("mn_products_updated"));
  }
  return res;
}

export async function batchUpdateSection(section, { selectedIds, order }) {
  clearApiCache();
  const res = await api.put(`/products/sections/${section}/batch`, { selectedIds, order });
  clearApiCache();
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("mn_products_updated"));
  }
  return res;
}

