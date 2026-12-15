import React, { useState, useEffect, useMemo } from "react";
import { 
  getProducts, 
  getSectionOrders, 
  batchUpdateSection 
} from "../../services/supabase/products";
import { getCategories } from "../../services/supabase/categories";
import { 
  Search, Filter, Save, RotateCcw, GripVertical, Check, X, 
  ArrowUp, ArrowDown, Loader2, CheckCircle2, 
  AlertCircle, ShoppingBag, Layers
} from "lucide-react";

/**
 * Reusable Section Manager for New Arrivals and Bestseller Items.
 * Supports independent selection, persistent drag-and-drop ordering, and live storefront sync.
 */
export default function AdminSectionManager({
  section = "new_arrivals", // 'new_arrivals' | 'bestsellers'
  title = "Manage New Arrivals",
  subtitle = "Choose and arrange exactly which products appear on the customer-facing storefront.",
  field = "featured", // 'featured' | 'bestseller'
  icon = Sparkles,
  badgeText = "New Arrival"
}) {
  const IconComponent = icon;
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notification, setNotification] = useState(null);

  const [allProducts, setAllProducts] = useState([]);
  const [categories, setCategories] = useState([]);

  // Selected product IDs in exact persistent display order
  const [orderedIds, setOrderedIds] = useState([]);
  const [initialIds, setInitialIds] = useState([]);

  // Filters
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all"); // 'all' | 'selected' | 'unselected'

  // Drag and drop state
  const [draggedIndex, setDraggedIndex] = useState(null);
  const [dragOverIndex, setDragOverIndex] = useState(null);

  // Load catalog and persistent orders
  const loadData = async (force = false) => {
    try {
      setLoading(true);
      const [prodsData, catsData, ordersData] = await Promise.all([
        getProducts(force),
        getCategories(force),
        getSectionOrders()
      ]);

      const prods = Array.isArray(prodsData) ? prodsData : [];
      setAllProducts(prods);
      setCategories(Array.isArray(catsData) ? catsData : []);

      // Get saved order from Supabase
      const savedOrder = section === "new_arrivals" 
        ? (ordersData?.newArrivals || []) 
        : (ordersData?.bestsellers || []);

      // Determine currently selected products from database
      const currentlySelected = prods.filter(p => {
        if (field === "featured") return Boolean(p.featured || p.isNew);
        if (field === "bestseller") return Boolean(p.bestseller || p.isBestseller);
        return false;
      });

      const selectedIdSet = new Set(currentlySelected.map(p => p.id));

      // Reconcile order:
      // 1. Keep items in saved order that are still in selectedIdSet
      const reconciled = savedOrder.filter(id => selectedIdSet.has(id));

      // 2. Append any selected items that weren't in the saved order list
      currentlySelected.forEach(p => {
        if (!reconciled.includes(p.id)) {
          reconciled.push(p.id);
        }
      });

      setOrderedIds(reconciled);
      setInitialIds(reconciled);
    } catch (err) {
      console.error(`Failed to load ${title} data:`, err);
      showNotification("error", "Failed to load catalog data: " + (err.message || err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData(false);
  }, [section]);

  const showNotification = (type, message) => {
    setNotification({ type, message });
    setTimeout(() => {
      setNotification(null);
    }, 4500);
  };

  // Set of selected product IDs
  const selectedSet = useMemo(() => new Set(orderedIds), [orderedIds]);

  // Check if there are unsaved changes
  const isDirty = useMemo(() => {
    if (orderedIds.length !== initialIds.length) return true;
    for (let i = 0; i < orderedIds.length; i++) {
      if (orderedIds[i] !== initialIds[i]) return true;
    }
    return false;
  }, [orderedIds, initialIds]);

  // Map of products by ID for fast lookup
  const productMap = useMemo(() => {
    const map = new Map();
    allProducts.forEach(p => map.set(p.id, p));
    return map;
  }, [allProducts]);

  // Ordered list of selected product objects
  const selectedProductList = useMemo(() => {
    return orderedIds
      .map(id => productMap.get(id))
      .filter(Boolean);
  }, [orderedIds, productMap]);

  // Filtered catalog products for selection browser
  const filteredProducts = useMemo(() => {
    return allProducts.filter(p => {
      // Search filter
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const matchesName = (p.name || "").toLowerCase().includes(q);
        const matchesSlug = (p.slug || "").toLowerCase().includes(q);
        if (!matchesName && !matchesSlug) return false;
      }

      // Category filter
      if (selectedCategory !== "all") {
        const matchesCategory = 
          p.category === selectedCategory || 
          p.categories?.slug === selectedCategory ||
          p.categoryId === selectedCategory;
        if (!matchesCategory) return false;
      }

      // Status filter
      const isSelected = selectedSet.has(p.id);
      if (statusFilter === "selected" && !isSelected) return false;
      if (statusFilter === "unselected" && isSelected) return false;

      return true;
    });
  }, [allProducts, searchQuery, selectedCategory, statusFilter, selectedSet]);

  // Toggle selection
  const handleToggleProduct = (product) => {
    const isSelected = selectedSet.has(product.id);
    if (isSelected) {
      // Remove: does not disturb relative order of remaining products
      setOrderedIds(prev => prev.filter(id => id !== product.id));
    } else {
      // Add: appended to the end by default, avoiding duplicates
      setOrderedIds(prev => {
        if (prev.includes(product.id)) return prev;
        return [...prev, product.id];
      });
    }
  };

  const handleSelectAllFiltered = () => {
    setOrderedIds(prev => {
      const newIds = [...prev];
      filteredProducts.forEach(p => {
        if (!newIds.includes(p.id)) {
          newIds.push(p.id);
        }
      });
      return newIds;
    });
  };

  const handleClearAllSelections = () => {
    if (window.confirm(`Are you sure you want to remove all products from ${badgeText}s?`)) {
      setOrderedIds([]);
    }
  };

  const handleReset = () => {
    setOrderedIds(initialIds);
  };

  // Reorder buttons (move up / down)
  const handleMove = (index, direction) => {
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= orderedIds.length) return;

    setOrderedIds(prev => {
      const copy = [...prev];
      const [item] = copy.splice(index, 1);
      copy.splice(targetIndex, 0, item);
      return copy;
    });
  };

  // Drag and drop handlers
  const handleDragStart = (e, index) => {
    setDraggedIndex(index);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", index.toString());
  };

  const handleDragOver = (e, index) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (dragOverIndex !== index) {
      setDragOverIndex(index);
    }
  };

  const handleDrop = (e, targetIndex) => {
    e.preventDefault();
    if (draggedIndex === null || draggedIndex === targetIndex) {
      setDraggedIndex(null);
      setDragOverIndex(null);
      return;
    }

    setOrderedIds(prev => {
      const copy = [...prev];
      const [item] = copy.splice(draggedIndex, 1);
      copy.splice(targetIndex, 0, item);
      return copy;
    });

    setDraggedIndex(null);
    setDragOverIndex(null);
  };

  const handleDragEnd = () => {
    setDraggedIndex(null);
    setDragOverIndex(null);
  };

  // Save changes to database (both selection flags and order)
  const handleSave = async () => {
    try {
      setSaving(true);
      await batchUpdateSection(section, {
        selectedIds: orderedIds,
        order: orderedIds
      });

      setInitialIds(orderedIds);
      showNotification("success", `Successfully saved ${orderedIds.length} ${badgeText} items and their display order to Supabase.`);
      await loadData(true);
    } catch (err) {
      console.error(`Failed to save ${title}:`, err);
      showNotification("error", "Failed to save: " + (err.message || err));
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center py-24 font-accent text-brand-text">
        <Loader2 className="w-8 h-8 animate-spin text-brand-primary mb-3" />
        <span className="text-xs font-semibold text-brand-text-muted">Loading {title.toLowerCase()}...</span>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6 max-w-7xl mx-auto font-accent text-left">
      {/* Header bar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-brand-card p-6 rounded-2xl border border-brand-border shadow-sm">
        <div className="flex items-center gap-3">
          <div className="p-3 bg-brand-primary/10 text-brand-primary rounded-xl">
            <IconComponent size={24} />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="font-serif text-xl md:text-2xl font-bold text-brand-text">{title}</h1>
              <span className="text-[10px] font-bold uppercase tracking-wider bg-brand-primary/10 text-brand-primary px-2.5 py-0.5 rounded-full">
                Independent Section
              </span>
            </div>
            <p className="text-xs text-brand-text-muted mt-1 max-w-2xl">{subtitle}</p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          {isDirty && (
            <button
              onClick={handleReset}
              disabled={saving}
              className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-brand-border bg-brand-secondary text-brand-text text-xs font-semibold hover:bg-brand-border/60 transition-colors"
            >
              <RotateCcw size={14} /> Reset
            </button>
          )}

          <button
            onClick={handleSave}
            disabled={saving}
            className={`flex items-center gap-2 px-6 py-2.5 rounded-xl text-white text-xs font-bold shadow-md transition-all ${
              isDirty 
                ? "bg-brand-primary hover:bg-brand-accent scale-[1.02]" 
                : "bg-brand-primary/80 hover:bg-brand-primary"
            }`}
          >
            {saving ? (
              <>
                <Loader2 size={16} className="animate-spin" /> Saving to Supabase...
              </>
            ) : (
              <>
                <Save size={16} /> Save Selection & Order
              </>
            )}
          </button>
        </div>
      </div>

      {/* Notifications */}
      {notification && (
        <div
          className={`flex items-center justify-between p-4 rounded-xl text-xs font-semibold border animate-in fade-in slide-in-from-top-2 duration-200 ${
            notification.type === "success"
              ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300"
              : "bg-rose-500/10 border-rose-500/30 text-rose-700 dark:text-rose-300"
          }`}
        >
          <div className="flex items-center gap-2">
            {notification.type === "success" ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}
            <span>{notification.message}</span>
          </div>
          <button onClick={() => setNotification(null)} className="p-1 hover:opacity-75">
            <X size={14} />
          </button>
        </div>
      )}

      {/* Main Grid: Left Column Drag-and-Drop Display Order, Right Column Product Catalog Selector */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        
        {/* Left Column (5 cols): Drag-and-Drop Ordering Panel */}
        <div className="lg:col-span-5 flex flex-col gap-4">
          <div className="bg-brand-card p-5 rounded-2xl border border-brand-border shadow-sm flex flex-col gap-4">
            <div className="flex items-center justify-between border-b border-brand-border pb-3">
              <div>
                <span className="font-serif font-bold text-sm text-brand-text flex items-center gap-2">
                  <Layers size={16} className="text-brand-primary" /> Storefront Display Order
                </span>
                <p className="text-[11px] text-brand-text-muted mt-0.5">
                  Drag items up or down to arrange their exact display order on the homepage.
                </p>
              </div>
              <span className="text-xs font-bold bg-brand-primary text-white px-2.5 py-1 rounded-full">
                {selectedProductList.length} Selected
              </span>
            </div>

            {selectedProductList.length === 0 ? (
              <div className="text-center py-12 px-4 bg-brand-secondary/40 rounded-xl border border-dashed border-brand-border">
                <ShoppingBag size={32} className="mx-auto text-brand-text-muted mb-2 opacity-50" />
                <p className="text-xs font-bold text-brand-text">No products in this section</p>
                <p className="text-[11px] text-brand-text-muted mt-1 max-w-xs mx-auto">
                  Select products from the catalog on the right to display them in {title}.
                </p>
              </div>
            ) : (
              <div className="flex flex-col gap-2 max-h-[600px] overflow-y-auto pr-1">
                {selectedProductList.map((product, index) => {
                  const isBeingDragged = draggedIndex === index;
                  const isOver = dragOverIndex === index;

                  return (
                    <div
                      key={product.id}
                      draggable={true}
                      onDragStart={(e) => handleDragStart(e, index)}
                      onDragOver={(e) => handleDragOver(e, index)}
                      onDrop={(e) => handleDrop(e, index)}
                      onDragEnd={handleDragEnd}
                      className={`flex items-center justify-between p-2.5 rounded-xl border transition-all cursor-grab active:cursor-grabbing select-none ${
                        isBeingDragged 
                          ? "opacity-40 border-brand-primary bg-brand-primary/5" 
                          : isOver
                          ? "border-brand-primary ring-2 ring-brand-primary/20 bg-brand-secondary scale-[1.01]"
                          : "bg-brand-secondary/40 border-brand-border hover:bg-brand-secondary/80"
                      }`}
                    >
                      {/* Drag Handle & Position Index */}
                      <div className="flex items-center gap-2.5 flex-1 min-w-0 mr-2">
                        <div className="text-brand-text-muted hover:text-brand-text cursor-grab">
                          <GripVertical size={16} />
                        </div>
                        <span className="w-5 h-5 flex items-center justify-center rounded-md bg-brand-card border border-brand-border text-[10px] font-bold text-brand-text-muted shrink-0">
                          {index + 1}
                        </span>
                        <img
                          src={product.image || product.image_url || "/placeholder.png"}
                          alt={product.name}
                          className="w-10 h-10 object-cover rounded-lg border border-brand-border shrink-0"
                        />
                        <div className="flex flex-col min-w-0">
                          <span className="text-xs font-bold text-brand-text truncate" title={product.name}>
                            {product.name}
                          </span>
                          <div className="flex items-center gap-2 text-[10px] text-brand-text-muted">
                            <span className="capitalize">{product.categoryName || product.category || "General"}</span>
                            <span>•</span>
                            <span className="font-semibold text-brand-primary font-mono">₹{product.price}</span>
                          </div>
                        </div>
                      </div>

                      {/* Move Up/Down and Remove Buttons */}
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          onClick={() => handleMove(index, -1)}
                          disabled={index === 0}
                          title="Move up"
                          className="p-1 rounded-md text-brand-text-muted hover:text-brand-text hover:bg-brand-card disabled:opacity-30 disabled:pointer-events-none"
                        >
                          <ArrowUp size={14} />
                        </button>
                        <button
                          onClick={() => handleMove(index, 1)}
                          disabled={index === selectedProductList.length - 1}
                          title="Move down"
                          className="p-1 rounded-md text-brand-text-muted hover:text-brand-text hover:bg-brand-card disabled:opacity-30 disabled:pointer-events-none"
                        >
                          <ArrowDown size={14} />
                        </button>
                        <button
                          onClick={() => handleToggleProduct(product)}
                          title={`Remove from ${badgeText}s`}
                          className="p-1 rounded-md text-brand-error hover:bg-brand-error/10 ml-1"
                        >
                          <X size={14} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {selectedProductList.length > 0 && (
              <div className="flex items-center justify-between border-t border-brand-border pt-3 mt-1">
                <button
                  onClick={handleClearAllSelections}
                  className="text-[11px] text-brand-error hover:underline font-semibold"
                >
                  Clear All from {badgeText}s
                </button>
                <span className="text-[10px] text-brand-text-muted">
                  Drag items or use arrows to adjust order
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Right Column (7 cols): Full Database Product Catalog Selector */}
        <div className="lg:col-span-7 flex flex-col gap-4">
          <div className="bg-brand-card p-5 rounded-2xl border border-brand-border shadow-sm flex flex-col gap-4">
            
            {/* Catalog Controls: Search, Category Filter, and Status Tabs */}
            <div className="flex flex-col gap-3">
              <div className="flex flex-col sm:flex-row gap-3 items-center justify-between">
                {/* Search */}
                <div className="relative w-full sm:w-72">
                  <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-brand-text-muted" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search catalog products..."
                    className="w-full bg-brand-secondary border border-brand-border pl-8 pr-3 py-2 rounded-xl text-xs outline-none focus:border-brand-primary"
                  />
                  {searchQuery && (
                    <button onClick={() => setSearchQuery("")} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-brand-text-muted hover:text-brand-text">
                      <X size={12} />
                    </button>
                  )}
                </div>

                {/* Category Dropdown */}
                <div className="flex items-center gap-2 w-full sm:w-auto">
                  <Filter size={14} className="text-brand-text-muted" />
                  <select
                    value={selectedCategory}
                    onChange={(e) => setSelectedCategory(e.target.value)}
                    className="bg-brand-secondary border border-brand-border px-3 py-2 rounded-xl text-xs outline-none focus:border-brand-primary"
                  >
                    <option value="all">All Categories ({categories.length})</option>
                    {categories.map((c) => (
                      <option key={c.id || c.slug} value={c.slug || c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Status Filter Tabs & Bulk Actions */}
              <div className="flex items-center justify-between border-t border-brand-border pt-3">
                <div className="flex items-center gap-1.5 bg-brand-secondary p-1 rounded-xl">
                  <button
                    onClick={() => setStatusFilter("all")}
                    className={`px-3 py-1 rounded-lg text-xs font-semibold transition-colors ${
                      statusFilter === "all" ? "bg-brand-card text-brand-primary shadow-sm" : "text-brand-text-muted hover:text-brand-text"
                    }`}
                  >
                    All ({allProducts.length})
                  </button>
                  <button
                    onClick={() => setStatusFilter("selected")}
                    className={`px-3 py-1 rounded-lg text-xs font-semibold transition-colors ${
                      statusFilter === "selected" ? "bg-brand-card text-brand-primary shadow-sm" : "text-brand-text-muted hover:text-brand-text"
                    }`}
                  >
                    Selected ({selectedSet.size})
                  </button>
                  <button
                    onClick={() => setStatusFilter("unselected")}
                    className={`px-3 py-1 rounded-lg text-xs font-semibold transition-colors ${
                      statusFilter === "unselected" ? "bg-brand-card text-brand-primary shadow-sm" : "text-brand-text-muted hover:text-brand-text"
                    }`}
                  >
                    Unselected ({allProducts.length - selectedSet.size})
                  </button>
                </div>

                {filteredProducts.length > 0 && (
                  <button
                    onClick={handleSelectAllFiltered}
                    className="text-[11px] font-bold text-brand-primary hover:underline"
                  >
                    + Add Filtered ({filteredProducts.length})
                  </button>
                )}
              </div>
            </div>

            {/* Catalog Products List */}
            {filteredProducts.length === 0 ? (
              <div className="text-center py-12 px-4 bg-brand-secondary/30 rounded-xl border border-dashed border-brand-border">
                <p className="text-xs font-bold text-brand-text">No products match the filter</p>
                <p className="text-[11px] text-brand-text-muted mt-1">Try clearing the search query or selecting a different category.</p>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-h-[600px] overflow-y-auto pr-1">
                {filteredProducts.map((product) => {
                  const isSelected = selectedSet.has(product.id);
                  const isStocked = (product.stock !== undefined ? product.stock : product.stockCount) > 0;

                  return (
                    <div
                      key={product.id}
                      onClick={() => handleToggleProduct(product)}
                      className={`flex items-center justify-between p-3 rounded-xl border transition-all cursor-pointer group ${
                        isSelected 
                          ? "bg-brand-primary/5 border-brand-primary ring-1 ring-brand-primary/30" 
                          : "bg-brand-secondary/30 border-brand-border hover:bg-brand-secondary/70"
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1 mr-2">
                        <img
                          src={product.image || product.image_url || "/placeholder.png"}
                          alt={product.name}
                          className="w-12 h-12 object-cover rounded-xl border border-brand-border shrink-0"
                        />
                        <div className="flex flex-col min-w-0">
                          <span className="text-xs font-bold text-brand-text truncate group-hover:text-brand-primary transition-colors" title={product.name}>
                            {product.name}
                          </span>
                          <span className="text-[10px] text-brand-text-muted capitalize">
                            {product.categoryName || product.category || "General"}
                          </span>
                          <div className="flex items-center gap-2 mt-1">
                            <span className="text-xs font-bold text-brand-primary font-mono">₹{product.price}</span>
                            <span className={`text-[9px] font-bold px-1.5 py-0.2 rounded ${
                              isStocked ? "bg-emerald-500/10 text-emerald-600" : "bg-rose-500/10 text-rose-600"
                            }`}>
                              {isStocked ? `Stock: ${product.stock ?? product.stockCount}` : "Out of stock"}
                            </span>
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleToggleProduct(product);
                        }}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all shrink-0 flex items-center gap-1.5 ${
                          isSelected
                            ? "bg-brand-primary text-white shadow-sm"
                            : "bg-brand-card border border-brand-border text-brand-text hover:bg-brand-primary hover:text-white"
                        }`}
                      >
                        {isSelected ? (
                          <>
                            <Check size={12} /> Selected
                          </>
                        ) : (
                          <>
                            + Add
                          </>
                        )}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

      </div>
    </div>
  );
}
