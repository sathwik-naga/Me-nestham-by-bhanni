import { Request, Response, NextFunction } from 'express';
import { ProductService } from '../services/product.service';
import { ProductRepository } from '../repositories/product.repository';
import { CategoryRepository } from '../repositories/category.repository';
import { ProductFilters } from '../interfaces/product.interface';
import { cacheService } from '../services/cache.service';

const productRepository = new ProductRepository();
const categoryRepository = new CategoryRepository();
const productService = new ProductService(productRepository, categoryRepository);

export class ProductController {
  /**
   * GET /api/products
   */
  async getAll(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const filters = req.query as unknown as ProductFilters;
      const { products, count, totalPages } = await productService.listProducts(filters);

      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');

      res.status(200).json({
        status: 'success',
        results: products.length,
        pagination: {
          page: filters.page || 1,
          limit: filters.limit || 12,
          total: count,
          totalPages,
        },
        data: {
          products,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/products/featured
   */
  async getFeatured(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 10;
      const cacheKey = `mn_cache_products_featured_${limit}`;
      const cached = await cacheService.get<any[]>(cacheKey);

      if (cached) {
        res.setHeader('X-Cache', 'HIT');
        res.status(200).json({
          status: 'success',
          results: cached.length,
          data: { products: cached },
        });
        return;
      }

      const products = await productService.getFeaturedProducts(limit);
      await cacheService.set(cacheKey, products, 300); // 5 Minutes TTL

      res.setHeader('X-Cache', 'MISS');
      res.status(200).json({
        status: 'success',
        results: products.length,
        data: { products },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/products/bestsellers
   */
  async getBestsellers(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 10;
      const cacheKey = `mn_cache_products_bestsellers_${limit}`;
      const cached = await cacheService.get<any[]>(cacheKey);

      if (cached) {
        res.setHeader('X-Cache', 'HIT');
        res.status(200).json({
          status: 'success',
          results: cached.length,
          data: { products: cached },
        });
        return;
      }

      const products = await productService.getBestsellerProducts(limit);
      await cacheService.set(cacheKey, products, 300); // 5 Minutes TTL

      res.setHeader('X-Cache', 'MISS');

      res.status(200).json({
        status: 'success',
        results: products.length,
        data: {
          products,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/products/new
   */
  async getNew(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 10;
      const products = await productService.getNewProducts(limit);

      res.status(200).json({
        status: 'success',
        results: products.length,
        data: {
          products,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/products/:idOrSlug
   */
  async getByIdOrSlug(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { idOrSlug } = req.params;
      const isUuid = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(idOrSlug);

      const product = isUuid
        ? await productService.getProductDetails(idOrSlug)
        : await productService.getProductBySlug(idOrSlug);

      res.status(200).json({
        status: 'success',
        data: {
          product,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/products (Admin Only)
   */
  async create(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const product = await productService.createProduct(req.body);
      await cacheService.invalidateAll();
      res.status(201).json({
        status: 'success',
        data: {
          product,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * PUT /api/products/:id (Admin Only)
   */
  async update(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const product = await productService.updateProduct(req.params.id, req.body);
      await cacheService.invalidateAll();
      res.status(200).json({
        status: 'success',
        data: {
          product,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * DELETE /api/products/:id (Admin Only - Soft Delete)
   */
  async delete(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      await productService.deleteProduct(req.params.id);
      await cacheService.invalidateAll();
      res.status(204).json({
        status: 'success',
        data: null,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/products/section-orders (Public & Admin)
   */
  async getSectionOrders(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      const orders = await productService.getSectionOrders();
      res.status(200).json({
        status: 'success',
        data: orders,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * PUT /api/products/section-orders/:section (Admin Only)
   */
  async updateSectionOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const rawSection = req.params.section;
      const section = rawSection === 'bestsellers' ? 'bestsellers' : 'new_arrivals';
      const { order } = req.body;

      if (!Array.isArray(order)) {
        res.status(400).json({ status: 'fail', message: 'order array required' });
        return;
      }

      await productService.updateSectionOrder(section, order);
      await cacheService.invalidateAll();

      res.status(200).json({
        status: 'success',
        message: `Order for ${section} updated successfully`,
        data: { section, order },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * PUT /api/products/sections/:section/batch (Admin Only)
   */
  async batchUpdateSection(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const rawSection = req.params.section;
      const section = rawSection === 'bestsellers' ? 'bestsellers' : 'new_arrivals';
      const { selectedIds, order } = req.body;

      if (!Array.isArray(selectedIds)) {
        res.status(400).json({ status: 'fail', message: 'selectedIds array required' });
        return;
      }

      await productService.batchUpdateSection(section, { selectedIds, order });
      await cacheService.invalidateAll();

      res.status(200).json({
        status: 'success',
        message: `${section} products and ordering updated successfully`,
      });
    } catch (error) {
      next(error);
    }
  }
}
