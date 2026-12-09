import { Module } from '@nestjs/common';
import { CategoriesController, CategoriesService } from './categories.js';
import { InventoryController, InventoryService } from './inventory.js';
import { ProductsController, ProductsService } from './products.js';

@Module({
  controllers: [CategoriesController, ProductsController, InventoryController],
  providers: [CategoriesService, ProductsService, InventoryService],
})
export class CatalogModule {}
