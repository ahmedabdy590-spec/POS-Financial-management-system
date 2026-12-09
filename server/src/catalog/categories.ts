import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Injectable,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { IsString, MaxLength, MinLength } from 'class-validator';
import { Roles } from '../common/auth-decorators.js';
import { Role } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';

export class CategoryDto {
  @IsString() @MinLength(2) @MaxLength(60) name: string;
}

@Injectable()
export class CategoriesService {
  constructor(private readonly prisma: PrismaService) {}

  list() {
    return this.prisma.category.findMany({
      orderBy: { name: 'asc' },
      include: { _count: { select: { products: true } } },
    });
  }

  create(dto: CategoryDto) {
    return this.prisma.category.create({ data: { name: dto.name.trim() } });
  }

  update(id: string, dto: CategoryDto) {
    return this.prisma.category.update({ where: { id }, data: { name: dto.name.trim() } });
  }

  /** Products in the category stay, with no category (onDelete: SetNull). */
  async remove(id: string) {
    await this.prisma.category.delete({ where: { id } });
  }
}

@Controller('categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @Get() list() {
    return this.categories.list();
  }

  @Roles(Role.OWNER, Role.MANAGER)
  @Post()
  create(@Body() dto: CategoryDto) {
    return this.categories.create(dto);
  }

  @Roles(Role.OWNER, Role.MANAGER)
  @Patch(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CategoryDto) {
    return this.categories.update(id, dto);
  }

  @Roles(Role.OWNER, Role.MANAGER)
  @Delete(':id')
  @HttpCode(204)
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.categories.remove(id);
  }
}
