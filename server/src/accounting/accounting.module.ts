import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Global,
  Module,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsBoolean,
  IsDate,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { type AuthUser, CurrentUser, Roles } from '../common/auth-decorators.js';
import { IsMoney, IsOmittable } from '../common/validators.js';
import { AccountType, JournalSource, Role } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditController, AuditService } from './audit.service.js';
import { LedgerService } from './ledger.service.js';
import { StatementsService } from './statements.service.js';

export class PeriodQueryDto {
  @IsOptional() @Type(() => Date) @IsDate() from?: Date;
  @IsOptional() @Type(() => Date) @IsDate() to?: Date;
}

export class AsOfQueryDto {
  @IsOptional() @Type(() => Date) @IsDate() asOf?: Date;
}

export class CreateAccountDto {
  @Matches(/^[1-6]\d{3}$/, { message: 'code must be 4 digits starting 1-6' }) code: string;
  @IsString() @MinLength(2) @MaxLength(80) name: string;
  @IsEnum(AccountType) type: AccountType;
  @IsOmittable() @IsString() @MaxLength(200) description?: string;
}

export class UpdateAccountDto {
  @IsOmittable() @IsString() @MinLength(2) @MaxLength(80) name?: string;
  @IsOmittable() @IsString() @MaxLength(200) description?: string;
  @IsOmittable() @IsBoolean() isActive?: boolean;
}

export class JournalLineDto {
  @Matches(/^\d{4}$/) accountCode: string;
  @IsOmittable() @IsMoney() debit?: string;
  @IsOmittable() @IsMoney() credit?: string;
  @IsOmittable() @IsString() @MaxLength(120) memo?: string;
}

export class ManualJournalDto {
  @IsOmittable() @Type(() => Date) @IsDate() date?: Date;
  @IsString() @MinLength(3) @MaxLength(200) memo: string;
  @ValidateNested({ each: true })
  @Type(() => JournalLineDto)
  @ArrayMinSize(2)
  @ArrayMaxSize(30)
  lines: JournalLineDto[];
}

export class JournalQueryDto extends PeriodQueryDto {
  @IsOptional() @IsEnum(JournalSource) source?: JournalSource;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) take?: number;
}

@Roles(Role.OWNER, Role.MANAGER)
@Controller('accounting')
export class AccountingController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly statements: StatementsService,
    private readonly audit: AuditService,
  ) {}

  @Get('accounts') accounts() {
    return this.statements.accountsWithBalances();
  }

  @Roles(Role.OWNER)
  @Post('accounts')
  async createAccount(@CurrentUser() user: AuthUser, @Body() dto: CreateAccountDto) {
    const expected: Record<string, AccountType[]> = {
      '1': ['ASSET'],
      '2': ['LIABILITY'],
      '3': ['EQUITY'],
      '4': ['REVENUE'],
      '5': ['EXPENSE'],
      '6': ['EXPENSE'],
    };
    if (!expected[dto.code[0]].includes(dto.type)) {
      throw new BadRequestException(`Codes starting with ${dto.code[0]} are for ${expected[dto.code[0]].join('/')} accounts`);
    }
    const account = await this.prisma.account.create({ data: dto });
    await this.audit.log(this.prisma, { userId: user.id, action: 'ACCOUNT_CHANGE', entity: 'Account', entityId: account.id, details: { created: { ...dto } } });
    return account;
  }

  @Roles(Role.OWNER)
  @Patch('accounts/:code')
  async updateAccount(@CurrentUser() user: AuthUser, @Param('code') code: string, @Body() dto: UpdateAccountDto) {
    const account = await this.prisma.account.findUniqueOrThrow({ where: { code } });
    if (account.isSystem && dto.isActive === false) {
      throw new BadRequestException('System accounts are used by automatic postings and cannot be deactivated');
    }
    const updated = await this.prisma.account.update({ where: { code }, data: dto });
    await this.audit.log(this.prisma, { userId: user.id, action: 'ACCOUNT_CHANGE', entity: 'Account', entityId: account.id, details: { ...dto } });
    return updated;
  }

  @Get('journals')
  journals(@Query() q: JournalQueryDto) {
    return this.prisma.journalEntry.findMany({
      where: {
        ...(q.source ? { source: q.source } : {}),
        date: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) },
      },
      include: {
        lines: { include: { account: { select: { code: true, name: true } } } },
        createdBy: { select: { name: true } },
      },
      orderBy: { number: 'desc' },
      take: q.take ?? 100,
    });
  }

  /** Owner-only correction entry. Must balance; recorded in the audit trail. */
  @Roles(Role.OWNER)
  @Post('journals')
  manualJournal(@CurrentUser() user: AuthUser, @Body() dto: ManualJournalDto) {
    return this.prisma.$transaction(async (tx) => {
      const entry = await this.ledger.post(tx, {
        source: 'MANUAL',
        memo: dto.memo,
        userId: user.id,
        date: dto.date,
        lines: dto.lines.map((l) => ({ account: l.accountCode, debit: l.debit, credit: l.credit, memo: l.memo })),
      });
      await this.audit.log(tx, {
        userId: user.id,
        action: 'MANUAL_JOURNAL',
        entity: 'JournalEntry',
        entityId: entry.id,
        details: { memo: dto.memo, lines: dto.lines.map((l) => ({ ...l })) },
      });
      return tx.journalEntry.findUniqueOrThrow({ where: { id: entry.id }, include: { lines: true } });
    });
  }

  @Get('trial-balance') trialBalance(@Query() q: AsOfQueryDto) {
    return this.statements.trialBalance(q.asOf);
  }

  @Get('profit-and-loss') profitAndLoss(@Query() q: PeriodQueryDto) {
    return this.statements.profitAndLoss(q.from, q.to);
  }

  @Get('balance-sheet') balanceSheet(@Query() q: AsOfQueryDto) {
    return this.statements.balanceSheet(q.asOf);
  }

  @Get('cash-flow') cashFlow(@Query() q: PeriodQueryDto) {
    return this.statements.cashFlow(q.from, q.to);
  }

  @Get('ledger/:code') accountLedger(@Param('code') code: string, @Query() q: PeriodQueryDto) {
    return this.statements.ledger(code, q.from, q.to);
  }
}

/** Global so every feature module can post journals and write audit entries. */
@Global()
@Module({
  controllers: [AccountingController, AuditController],
  providers: [LedgerService, AuditService, StatementsService],
  exports: [LedgerService, AuditService, StatementsService],
})
export class AccountingModule {}
