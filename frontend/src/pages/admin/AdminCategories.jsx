import React, { useState, useEffect, useRef } from "react";
import { getCategories, createCategory, updateCategory, deleteCategory } from "../../services/supabase/categories";
import { getProducts } from "../../services/supabase/products";
import {
  validateImageFile,
  extractStoragePath,
  uploadCategoryImageToStorage,
  deleteCategoryImageFromStorage
} from "../../services/storage";
import {
  Plus, Edit, Trash2, Save, X, Loader2, Upload,
  Image as ImageIcon, AlertCircle, CheckCircle2, RotateCcw
} from "lucide-react";

export default function AdminCategories() {
  const [categories, setCategories] = useState([]);
  const [formOpen, setFormOpen] = useState(false);
  const [editingCategory, setEditingCategory] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  // Form states
  const [name, setName] = useState("");
  const [image, setImage] = useState("");
  const [description, setDescription] = useState("");
  const [formError, setFormError] = useState("");

  // Uploader states
  const [dragActive, setDragActive] = useState(false);
  const [uploadStatus, setUploadStatus] = useState("idle"); // 'idle' | 'uploading' | 'success' | 'error'
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadError, setUploadError] = useState("");
  const [localPreviewUrl, setLocalPreviewUrl] = useState("");
  const [selectedFileName, setSelectedFileName] = useState("");

  const fileInputRef = useRef(null);
  const failedFileRef = useRef(null);
  const originalImageUrlRef = useRef("");
  const sessionUploadedUrlsRef = useRef([]);
  const tempFolderIdRef = useRef(`cat-${Date.now()}`);
  const localPreviewRef = useRef("");

  const revokeLocalPreview = () => {
    if (localPreviewRef.current) {
      URL.revokeObjectURL(localPreviewRef.current);
      localPreviewRef.current = "";
    }
    setLocalPreviewUrl("");
  };

  useEffect(() => {
    return () => {
      revokeLocalPreview();
    };
  }, []);

  const syncCategoriesCache = async () => {
    const [rawCats, products] = await Promise.all([
      getCategories(true),
      getProducts()
    ]);
    const mappedCategories = rawCats.map((c) => {
      const hasRealImage = Boolean(c.image_url && c.image_url !== "/placeholder.png");
      return {
        id: c.id,
        name: c.name,
        slug: c.slug,
        description: c.description || "",
        rawImageUrl: hasRealImage ? c.image_url : "",
        image: hasRealImage ? c.image_url : "/placeholder.png",
        productCount: products.filter((p) => p.category === c.slug).length,
      };
    });
    localStorage.setItem("mn_categories", JSON.stringify(mappedCategories));
    return mappedCategories;
  };

  const loadCategoriesData = async () => {
    try {
      setLoading(true);
      const [catsData, products] = await Promise.all([
        getCategories(),
        getProducts()
      ]);
      const mapped = catsData.map(c => {
        const hasRealImage = Boolean(c.image_url && c.image_url !== "/placeholder.png");
        return {
          id: c.id,
          name: c.name,
          slug: c.slug,
          description: c.description || "",
          rawImageUrl: hasRealImage ? c.image_url : "",
          image: hasRealImage ? c.image_url : "/placeholder.png",
          productCount: products.filter(p => p.category === c.slug).length
        };
      });
      setCategories(mapped);
    } catch (err) {
      console.error("Failed to load categories:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadCategoriesData();
  }, []);

  const resetForm = () => {
    setName("");
    setImage("");
    setDescription("");
    setEditingCategory(null);
    setFormError("");
    setDragActive(false);
    setUploadStatus("idle");
    setUploadProgress(0);
    setUploadError("");
    setSelectedFileName("");
    failedFileRef.current = null;
    originalImageUrlRef.current = "";
    sessionUploadedUrlsRef.current = [];
    tempFolderIdRef.current = `cat-${Date.now()}`;
    revokeLocalPreview();
  };

  const handleCancelForm = async () => {
    const unsavedUrls = [...sessionUploadedUrlsRef.current];
    setFormOpen(false);
    resetForm();

    // Clean up any newly uploaded images that were never saved
    await Promise.all(
      unsavedUrls
        .filter((url) => extractStoragePath(url))
        .map((url) => deleteCategoryImageFromStorage(url))
    );
  };

  const handleEditClick = (cat) => {
    resetForm();
    const existingUrl = cat.rawImageUrl || (cat.image && cat.image !== "/placeholder.png" ? cat.image : "");
    originalImageUrlRef.current = existingUrl;
    setEditingCategory(cat);
    setName(cat.name);
    setImage(existingUrl);
    setDescription(cat.description);
    setFormOpen(true);
  };

  const uploadCategoryFile = async (file) => {
    if (!file || uploadStatus === "uploading") return;

    const validationError = validateImageFile(file);
    if (validationError) {
      setUploadError(validationError);
      setUploadStatus("error");
      return;
    }

    revokeLocalPreview();
    const preview = URL.createObjectURL(file);
    localPreviewRef.current = preview;
    setLocalPreviewUrl(preview);
    setSelectedFileName(file.name);
    setUploadError("");
    setFormError("");
    setUploadStatus("uploading");
    setUploadProgress(10);
    failedFileRef.current = null;

    try {
      const { publicUrl } = await uploadCategoryImageToStorage({
        file,
        categoryId: editingCategory ? editingCategory.id : null,
        tempFolderId: tempFolderIdRef.current,
        onProgress: (p) => setUploadProgress(p),
      });

      // Avoid orphaned session uploads if replacing an unsaved session image
      const previousUrl = image;
      if (
        previousUrl &&
        previousUrl !== originalImageUrlRef.current &&
        previousUrl !== publicUrl &&
        sessionUploadedUrlsRef.current.includes(previousUrl) &&
        extractStoragePath(previousUrl)
      ) {
        sessionUploadedUrlsRef.current = sessionUploadedUrlsRef.current.filter((u) => u !== previousUrl);
        deleteCategoryImageFromStorage(previousUrl);
      }

      if (!sessionUploadedUrlsRef.current.includes(publicUrl)) {
        sessionUploadedUrlsRef.current.push(publicUrl);
      }

      setImage(publicUrl);
      setUploadStatus("success");
      setUploadProgress(100);
      revokeLocalPreview();
    } catch (err) {
      console.error("Category image upload failed:", err);
      failedFileRef.current = file;
      setUploadStatus("error");
      setUploadProgress(0);
      setUploadError(err.message || "Image upload failed. Please try again.");
    }
  };

  const handleFileInputChange = (e) => {
    const file = e.target.files?.[0];
    if (file) {
      uploadCategoryFile(file);
    }
    e.target.value = "";
  };

  const handleDrag = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === "dragenter" || e.type === "dragover") {
      setDragActive(true);
    } else if (e.type === "dragleave") {
      setDragActive(false);
    }
  };

  const handleDrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    const files = e.dataTransfer?.files;
    if (files && files.length > 0) {
      uploadCategoryFile(files[0]);
    }
  };

  const handleRemoveImage = () => {
    if (uploadStatus === "uploading") return;

    revokeLocalPreview();
    failedFileRef.current = null;
    setUploadStatus("idle");
    setUploadProgress(0);
    setUploadError("");
    setSelectedFileName("");

    // Clean up unsaved session upload immediately; never delete original stored image until Save succeeds
    const currentUrl = image;
    if (
      currentUrl &&
      currentUrl !== originalImageUrlRef.current &&
      sessionUploadedUrlsRef.current.includes(currentUrl) &&
      extractStoragePath(currentUrl)
    ) {
      sessionUploadedUrlsRef.current = sessionUploadedUrlsRef.current.filter((u) => u !== currentUrl);
      deleteCategoryImageFromStorage(currentUrl);
    }

    setImage("");
  };

  const handleDismissUploadError = () => {
    revokeLocalPreview();
    failedFileRef.current = null;
    setUploadError("");
    setUploadStatus("idle");
    setUploadProgress(0);
    setSelectedFileName("");
  };

  const handleDeleteClick = async (id) => {
    const cat = categories.find(c => c.id === id);
    if (!cat) return;
    
    if (cat.productCount > 0) {
      alert("Denied: You cannot delete this category because there are active products associated with it.");
      return;
    }

    if (window.confirm("Are you sure you want to delete this category?")) {
      try {
        await deleteCategory(id);
        await syncCategoriesCache();
        await loadCategoriesData();
        alert("Category deleted successfully.");
      } catch (err) {
        alert(err.message || "Failed to delete category.");
      }
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setFormError("");

    if (uploadStatus === "uploading") {
      setFormError("Please wait for the category image upload to complete before saving.");
      return;
    }

    if (!name.trim() || !description.trim()) {
      setFormError("Please enter both a category title and description.");
      return;
    }

    const savedImageUrl = image.trim() ? image.trim() : null;
    const payload = {
      name: name.trim(),
      description: description.trim(),
      image_url: savedImageUrl,
      is_active: true
    };

    try {
      setSaving(true);
      if (editingCategory) {
        await updateCategory(editingCategory.id, payload);
      } else {
        await createCategory(payload);
      }

      // Clean up replaced original image or unused session uploads ONLY after DB update succeeds
      const cleanupTargets = new Set();
      if (
        editingCategory &&
        originalImageUrlRef.current &&
        originalImageUrlRef.current !== savedImageUrl &&
        extractStoragePath(originalImageUrlRef.current)
      ) {
        cleanupTargets.add(originalImageUrlRef.current);
      }

      for (const sessionUrl of sessionUploadedUrlsRef.current) {
        if (sessionUrl !== savedImageUrl && extractStoragePath(sessionUrl)) {
          cleanupTargets.add(sessionUrl);
        }
      }

      if (cleanupTargets.size > 0) {
        Promise.all(Array.from(cleanupTargets).map((url) => deleteCategoryImageFromStorage(url))).catch((cleanupErr) => {
          console.warn("Deferred category image cleanup warning:", cleanupErr);
        });
      }

      await syncCategoriesCache();
      await loadCategoriesData();
      setFormOpen(false);
      resetForm();
      alert(editingCategory ? "Category updated successfully." : "Category created successfully.");
    } catch (err) {
      setFormError(err.message || "Failed to save category.");
    } finally {
      setSaving(false);
    }
  };

  const activePreviewSrc = localPreviewUrl || image;

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20 font-accent text-brand-text">
        <div className="flex flex-col items-center gap-3">
          <Loader2 className="w-8 h-8 animate-spin text-brand-primary" />
          <span className="text-xs font-semibold text-brand-text-muted">Loading categories...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6 font-accent text-left relative text-xs text-brand-text">
      {/* Page Heading & Action triggers */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-brand-border pb-4">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-serif text-xl md:text-2xl font-bold text-brand-text">
              Categories Hub
            </h1>
            <span className="text-[10px] font-bold uppercase tracking-wider text-brand-accent bg-brand-secondary border border-brand-border px-2 py-0.5 rounded-full">
              Admin
            </span>
            <span className="text-[11px] font-semibold text-brand-primary">
              Me Nestham by Bhanni
            </span>
          </div>
          <p className="text-brand-text-muted">Manage product discovery category collections.</p>
        </div>
        {!formOpen && (
          <button 
            onClick={() => { resetForm(); setFormOpen(true); }}
            className="bg-brand-primary text-white font-semibold px-5 py-2.5 rounded-xl hover:bg-brand-accent shadow flex items-center gap-1 cursor-pointer self-start sm:self-auto"
          >
            <Plus size={14} /> Add Category
          </button>
        )}
      </div>

      {formOpen ? (
        // FORM VIEW
        <form onSubmit={handleSubmit} className="bg-brand-card border border-brand-border rounded-3xl p-6 shadow-md flex flex-col gap-5 max-w-xl w-full">
          <div className="flex items-center justify-between border-b border-brand-border pb-3">
            <h3 className="font-serif font-bold text-base">
              {editingCategory ? `Edit: ${editingCategory.name}` : "Create Catalog Category"}
            </h3>
            <button
              type="button"
              onClick={handleCancelForm}
              className="p-1.5 rounded-lg hover:bg-brand-secondary text-brand-text-muted transition-colors cursor-pointer"
              aria-label="Close category form"
            >
              <X size={16} />
            </button>
          </div>

          {formError && (
            <div className="flex items-start gap-2.5 bg-brand-error/10 border border-brand-error/30 text-brand-error px-3.5 py-2.5 rounded-xl text-xs">
              <AlertCircle size={15} className="shrink-0 mt-0.5" />
              <span>{formError}</span>
            </div>
          )}

          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <span className="font-semibold text-brand-text">Category Title</span>
              <input
                type="text"
                required
                placeholder="e.g. Traditional Fine Art"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="bg-brand-secondary border border-brand-border px-3.5 py-2.5 rounded-xl outline-none focus:border-brand-primary transition-colors"
              />
            </div>

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-brand-text">Category Banner Image</span>
                <span className="text-[11px] text-brand-text-muted">JPG, JPEG, PNG, WEBP (Max 5 MB)</span>
              </div>

              <input
                ref={fileInputRef}
                type="file"
                accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/jpg,image/png,image/webp"
                onChange={handleFileInputChange}
                className="hidden"
              />

              <div
                onDragEnter={handleDrag}
                onDragOver={handleDrag}
                onDragLeave={handleDrag}
                onDrop={handleDrop}
                className={`rounded-2xl border-2 border-dashed p-5 transition-all ${
                  dragActive
                    ? "border-brand-primary bg-brand-primary/5"
                    : "border-brand-border bg-brand-secondary/50 hover:border-brand-primary/60"
                }`}
              >
                {activePreviewSrc ? (
                  <div className="flex flex-col gap-3">
                    <div className="relative rounded-xl overflow-hidden border border-brand-border bg-brand-card">
                      <img
                        src={activePreviewSrc}
                        alt={name ? `${name} preview` : "Category image preview"}
                        className={`w-full h-44 object-cover transition-opacity ${
                          uploadStatus === "uploading" ? "opacity-55" : "opacity-100"
                        }`}
                      />

                      {uploadStatus === "uploading" && (
                        <div className="absolute inset-0 bg-brand-bg/70 backdrop-blur-[1px] flex flex-col items-center justify-center gap-2 p-4">
                          <Loader2 className="w-6 h-6 animate-spin text-brand-primary" />
                          <span className="text-xs font-semibold text-brand-text">
                            Uploading {selectedFileName || "image"}... {uploadProgress}%
                          </span>
                          <div className="w-48 max-w-full h-1.5 bg-brand-secondary rounded-full overflow-hidden border border-brand-border">
                            <div
                              className="h-full bg-brand-primary transition-all duration-300 rounded-full"
                              style={{ width: `${uploadProgress}%` }}
                            />
                          </div>
                        </div>
                      )}

                      {uploadStatus === "success" && (
                        <span className="absolute top-2.5 left-2.5 inline-flex items-center gap-1 bg-brand-card/95 border border-brand-border text-brand-success text-[11px] font-semibold px-2.5 py-1 rounded-full shadow-sm">
                          <CheckCircle2 size={12} /> Uploaded
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-[11px] text-brand-text-muted min-w-0">
                        <ImageIcon size={13} className="shrink-0 text-brand-primary" />
                        <span className="truncate">
                          {selectedFileName
                            ? selectedFileName
                            : editingCategory
                              ? "Current category image"
                              : "Uploaded category image"}
                        </span>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={uploadStatus === "uploading"}
                          onClick={() => fileInputRef.current?.click()}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-brand-border bg-brand-card hover:bg-brand-secondary text-brand-text font-semibold transition-colors cursor-pointer disabled:opacity-50"
                        >
                          <Upload size={12} /> Replace Image
                        </button>
                        <button
                          type="button"
                          disabled={uploadStatus === "uploading"}
                          onClick={handleRemoveImage}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-brand-error/30 bg-brand-card hover:bg-brand-error/10 text-brand-error font-semibold transition-colors cursor-pointer disabled:opacity-50"
                        >
                          <Trash2 size={12} /> Remove
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col items-center justify-center text-center py-4 gap-2.5">
                    <div className="w-11 h-11 rounded-full bg-brand-primary/10 text-brand-primary flex items-center justify-center">
                      <Upload size={20} />
                    </div>
                    <div className="flex flex-col gap-0.5">
                      <p className="text-sm font-semibold text-brand-text">
                        Drag and drop category image here
                      </p>
                      <p className="text-[11px] text-brand-text-muted">
                        Supports JPG, JPEG, PNG, and WEBP up to 5 MB
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={uploadStatus === "uploading"}
                      onClick={() => fileInputRef.current?.click()}
                      className="mt-1 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand-card border border-brand-border hover:border-brand-primary hover:bg-brand-secondary text-brand-primary font-semibold shadow-sm transition-colors cursor-pointer disabled:opacity-50"
                    >
                      <ImageIcon size={14} /> Browse Images
                    </button>
                  </div>
                )}

                {uploadError && (
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 bg-brand-error/10 border border-brand-error/30 text-brand-error px-3 py-2 rounded-xl text-[11px]">
                    <div className="flex items-start gap-2 min-w-0 flex-1">
                      <AlertCircle size={14} className="shrink-0 mt-0.5" />
                      <span className="break-words">{uploadError}</span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {failedFileRef.current && (
                        <button
                          type="button"
                          onClick={() => uploadCategoryFile(failedFileRef.current)}
                          className="inline-flex items-center gap-1 font-semibold underline hover:opacity-80 cursor-pointer"
                        >
                          <RotateCcw size={11} /> Retry
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleDismissUploadError}
                        className="font-semibold underline hover:opacity-80 cursor-pointer"
                      >
                        Dismiss
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="font-semibold text-brand-text">Description summary</span>
              <textarea
                rows={3}
                required
                placeholder="Brief summary of legacy art collections..."
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="bg-brand-secondary border border-brand-border p-3.5 rounded-xl outline-none focus:border-brand-primary transition-colors"
              />
            </div>
          </div>

          <div className="flex justify-end gap-3 mt-2 border-t border-brand-border pt-3">
            <button 
              type="button" 
              disabled={saving}
              onClick={handleCancelForm}
              className="border border-brand-border px-4 py-2.5 rounded-xl hover:bg-brand-secondary cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>
            <button 
              type="submit" 
              disabled={saving || uploadStatus === "uploading"}
              className="bg-brand-primary text-white px-5 py-2.5 rounded-xl font-semibold hover:bg-brand-accent shadow flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={12} />}
              {saving ? "Saving..." : "Save Category"}
            </button>
          </div>
        </form>
      ) : (
        // TABLE VIEW
        <div className="bg-brand-card border border-brand-border rounded-3xl overflow-hidden shadow-sm">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-brand-secondary  border-b border-brand-border font-serif font-bold text-brand-text">
                <th className="px-6 py-4">Banner</th>
                <th className="px-6 py-4">Category Name</th>
                <th className="px-6 py-4">Slug link</th>
                <th className="px-6 py-4">Total Products</th>
                <th className="px-6 py-4 text-center">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-brand-border/60">
              {categories.map((cat) => (
                <tr key={cat.id} className="hover:bg-brand-secondary/35 text-brand-text-muted font-medium">
                  <td className="px-6 py-3">
                    <img src={cat.image} alt={cat.name} className="w-12 h-10 object-cover rounded-lg border" />
                  </td>
                  <td className="px-6 py-3 font-serif font-bold text-brand-text">{cat.name}</td>
                  <td className="px-6 py-3 font-mono">{cat.slug}</td>
                  <td className="px-6 py-3 font-semibold">{cat.productCount} Items</td>
                  <td className="px-6 py-3 text-center">
                    <div className="flex justify-center gap-3">
                      <button
                        onClick={() => handleEditClick(cat)}
                        className="p-1.5 hover:bg-brand-secondary text-brand-accent rounded-lg border"
                      >
                        <Edit size={13} />
                      </button>
                      <button
                        onClick={() => handleDeleteClick(cat.id)}
                        className="p-1.5 hover:bg-brand-secondary text-brand-error rounded-lg border"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
