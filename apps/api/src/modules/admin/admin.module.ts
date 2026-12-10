import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Module,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ApiError } from '../../common/http';
import { LedgerModule } from '../../common/ledger';
import { ProvidersModule } from '../../providers/providers.module';
import { PageDto } from '../home/home.dto';
import { OrderModule } from '../home/orders/order.module';
import { OrderStateModule } from '../home/orders/order-state';
import { MineModule } from '../mine/mine.module';
import { WalletModule } from '../mine/wallet/wallet.module';
import { AdminAudit, type AdminActor } from './admin-audit';
import {
  AdminAuthController,
  AdminAuthService,
  AdminGuard,
  AdminRoles,
  CurrentAdmin,
} from './admin-auth';
import { AdminCatalog } from './admin-catalog';
import { AdminFinance } from './admin-finance';
import { AdminOperations } from './admin-operations';
import {
  AdminBanDto,
  AdminCatalogDto,
  AdminDisputeDto,
  AdminListDto,
  AdminModerationDto,
  AdminReportDto,
  AdminWithdrawalDto,
} from './admin.dto';

function numericId(id: string) {
  if (!/^[1-9]\d{0,18}$/.test(id) || BigInt(id) > 9223372036854775807n)
    throw new ApiError(40001, '编号无效');
  return id;
}

@ApiTags('Admin')
@ApiBearerAuth()
@UseGuards(AdminGuard)
@Controller('admin')
class AdminController {
  constructor(
    private readonly ops: AdminOperations,
    private readonly finance: AdminFinance,
    private readonly catalog: AdminCatalog,
  ) {}

  @Get('moderation')
  @Header('Cache-Control', 'no-store')
  @AdminRoles('reviewer')
  moderation(@Query() query: AdminListDto) {
    return this.ops.moderation(query);
  }

  @Post('moderation/:id/resolve')
  @HttpCode(200)
  @AdminRoles('reviewer')
  moderate(
    @CurrentAdmin() actor: AdminActor,
    @Param('id') id: string,
    @Body() dto: AdminModerationDto,
  ) {
    return this.ops.moderate(actor, numericId(id), dto);
  }

  @Get('users')
  @AdminRoles('support')
  users(@Query() query: AdminListDto) {
    return this.ops.users(query);
  }

  @Post('users/:id/ban')
  @HttpCode(200)
  @AdminRoles('support')
  ban(@CurrentAdmin() actor: AdminActor, @Param('id') id: string, @Body() dto: AdminBanDto) {
    return this.ops.ban(actor, numericId(id), dto.banned);
  }

  @Get('users/:id/identity')
  @Header('Cache-Control', 'no-store')
  @AdminRoles('support')
  identity(@CurrentAdmin() actor: AdminActor, @Param('id') id: string) {
    return this.ops.identity(actor, numericId(id));
  }

  @Get('orders')
  @AdminRoles('support', 'finance')
  orders(@Query() query: AdminListDto) {
    return this.finance.listOrders(query);
  }

  @Get('disputes')
  @AdminRoles('support', 'finance')
  disputes(@Query() query: AdminListDto) {
    return this.finance.disputes(query);
  }

  @Post('disputes/:id/arbitrate')
  @HttpCode(200)
  @AdminRoles('finance')
  arbitrate(
    @CurrentAdmin() actor: AdminActor,
    @Param('id') id: string,
    @Body() dto: AdminDisputeDto,
  ) {
    return this.finance.arbitrate(actor, numericId(id), dto);
  }

  @Get('finance/withdrawals')
  @AdminRoles('finance')
  withdrawals(@Query() query: AdminListDto) {
    return this.finance.withdrawals(query);
  }

  @Post('finance/withdrawals/:id/review')
  @HttpCode(200)
  @AdminRoles('finance')
  reviewWithdrawal(
    @CurrentAdmin() actor: AdminActor,
    @Param('id') id: string,
    @Body() dto: AdminWithdrawalDto,
  ) {
    return this.finance.reviewWithdrawal(actor, numericId(id), dto);
  }

  @Get('finance/reconciliation')
  @AdminRoles('finance')
  reconciliation(@Query() query: PageDto) {
    return this.finance.reconciliation(query.limit ?? 30);
  }

  @Post('finance/operations/:number/retry')
  @HttpCode(200)
  @AdminRoles('finance')
  retryOperation(@CurrentAdmin() actor: AdminActor, @Param('number') number: string) {
    return this.finance.retryOperation(actor, number);
  }

  @Get('finance/reconciliation/:id')
  @AdminRoles('finance')
  reconcileOrder(@Param('id') id: string) {
    return this.finance.reconciliation(1, numericId(id));
  }

  @Get('finance/iap')
  @AdminRoles('finance')
  iap(@Query() query: AdminListDto) {
    return this.finance.iap(query);
  }

  @Post('finance/ledger/:kind/export')
  @HttpCode(200)
  @AdminRoles('finance')
  exportLedger(@CurrentAdmin() actor: AdminActor, @Param('kind') kind: string) {
    if (kind !== 'wallet' && kind !== 'platform') throw new ApiError(40001, '流水类型无效');
    return this.finance.exportLedger(actor, kind);
  }

  @Get('reports')
  @AdminRoles('support')
  reports(@Query() query: AdminListDto) {
    return this.ops.reports(query);
  }

  @Post('reports/:id/resolve')
  @HttpCode(200)
  @AdminRoles('support')
  resolveReport(
    @CurrentAdmin() actor: AdminActor,
    @Param('id') id: string,
    @Body() dto: AdminReportDto,
  ) {
    return this.ops.resolveReport(actor, numericId(id), dto);
  }

  @Get('risk/accounts')
  @AdminRoles('support')
  risk(@Query() query: PageDto) {
    return this.ops.risk(query.limit ?? 30);
  }

  @Get('audit-logs')
  @AdminRoles()
  auditLogs(@Query() query: PageDto) {
    return this.ops.auditLogs(query);
  }

  @Get('catalog/:kind')
  @AdminRoles()
  catalogList(@Param('kind') kind: string, @Query() query: PageDto) {
    return this.catalog.list(kind, query.limit ?? 30, query.cursor);
  }

  @Post('catalog/:kind')
  @AdminRoles()
  catalogCreate(
    @CurrentAdmin() actor: AdminActor,
    @Param('kind') kind: string,
    @Body() dto: AdminCatalogDto,
  ) {
    return this.catalog.save(actor, kind, dto.values);
  }

  @Put('catalog/:kind/:key')
  @AdminRoles()
  catalogUpdate(
    @CurrentAdmin() actor: AdminActor,
    @Param('kind') kind: string,
    @Param('key') key: string,
    @Body() dto: AdminCatalogDto,
  ) {
    return this.catalog.save(actor, kind, dto.values, key);
  }
}

@Module({
  imports: [LedgerModule, MineModule, OrderModule, OrderStateModule, WalletModule, ProvidersModule],
  controllers: [AdminController, AdminAuthController],
  providers: [
    AdminAudit,
    AdminAuthService,
    AdminGuard,
    AdminOperations,
    AdminFinance,
    AdminCatalog,
  ],
})
export class AdminModule {}
