// Staff accounts: only the OWNER can create staff or change roles.
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Injectable,
  Module,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import bcrypt from 'bcrypt';
import { Transform } from 'class-transformer';
import { IsBoolean, IsEmail, IsEnum, IsString, MaxLength, MinLength } from 'class-validator';
import { AuditService } from '../accounting/audit.service.js';
import { type AuthUser, CurrentUser, Roles } from '../common/auth-decorators.js';
import { IsOmittable } from '../common/validators.js';
import { Role } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { BCRYPT_ROUNDS } from '../auth/auth.service.js';

export class CreateUserDto {
  @IsString() @MinLength(2) @MaxLength(100) name: string;
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsEmail()
  email: string;
  @IsString() @MinLength(8) @MaxLength(200) password: string;
  @IsEnum(Role) role: Role;
}

export class UpdateUserDto {
  @IsOmittable() @IsString() @MinLength(2) @MaxLength(100) name?: string;
  @IsOmittable() @IsEnum(Role) role?: Role;
  @IsOmittable() @IsBoolean() isActive?: boolean;
}

const select = { id: true, name: true, email: true, role: true, isActive: true, createdAt: true } as const;

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  list() {
    return this.prisma.user.findMany({ select, orderBy: { createdAt: 'asc' } });
  }

  async create(actor: AuthUser, dto: CreateUserDto) {
    if (await this.prisma.user.findUnique({ where: { email: dto.email } })) {
      throw new ConflictException('An account with this email already exists');
    }
    const user = await this.prisma.user.create({
      data: {
        name: dto.name,
        email: dto.email,
        role: dto.role,
        passwordHash: await bcrypt.hash(dto.password, BCRYPT_ROUNDS),
      },
      select,
    });
    await this.audit.log(this.prisma, { userId: actor.id, action: 'USER_CREATED', entity: 'User', entityId: user.id, details: { name: user.name, role: user.role } });
    return user;
  }

  async update(actor: AuthUser, id: string, dto: UpdateUserDto) {
    if (actor.id === id && (dto.role !== undefined || dto.isActive === false)) {
      throw new BadRequestException('You cannot change your own role or deactivate yourself');
    }
    const before = await this.prisma.user.findUniqueOrThrow({ where: { id }, select });
    const user = await this.prisma.user.update({ where: { id }, data: dto, select });
    if (dto.role !== undefined && dto.role !== before.role) {
      await this.audit.log(this.prisma, { userId: actor.id, action: 'ROLE_CHANGE', entity: 'User', entityId: id, details: { name: user.name, from: before.role, to: user.role } });
    }
    if (dto.isActive !== undefined && dto.isActive !== before.isActive) {
      await this.audit.log(this.prisma, { userId: actor.id, action: 'USER_STATUS', entity: 'User', entityId: id, details: { name: user.name, active: user.isActive } });
    }
    return user;
  }
}

@Roles(Role.OWNER)
@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get() list() {
    return this.users.list();
  }

  @Post() create(@CurrentUser() actor: AuthUser, @Body() dto: CreateUserDto) {
    return this.users.create(actor, dto);
  }

  @Patch(':id')
  update(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateUserDto) {
    return this.users.update(actor, id, dto);
  }
}

@Module({ controllers: [UsersController], providers: [UsersService] })
export class UsersModule {}
