import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { Database } from '../../common/database';
import { ApiError } from '../../common/http';
import { basisPoints } from '../../common/money';
import { AdminAudit, type AdminActor } from './admin-audit';

type Field =
  'text' | 'url' | 'integer' | 'money' | 'weight' | 'boolean' | 'date' | 'json' | readonly string[];
type Catalog = {
  table: string;
  key: 'id' | 'key' | 'level';
  fields: Record<string, Field>;
  required: string[];
  nullable?: string[];
};

const catalogs: Record<string, Catalog> = {
  categories: {
    table: 'skill_categories',
    key: 'id',
    required: ['name'],
    fields: {
      parent_id: 'integer',
      name: 'text',
      icon_url: 'url',
      sort: 'integer',
      need_qualification: 'boolean',
      allow_onsite: 'boolean',
      is_enabled: 'boolean',
    },
    nullable: ['parent_id', 'icon_url'],
  },
  banners: {
    table: 'banners',
    key: 'id',
    required: ['position', 'image_url', 'start_at', 'end_at'],
    fields: {
      position: ['home_top', 'discover_top', 'popup'],
      image_url: 'url',
      jump_url: 'url',
      city_code: 'text',
      start_at: 'date',
      end_at: 'date',
      sort: 'integer',
    },
    nullable: ['jump_url', 'city_code'],
  },
  coupons: {
    table: 'coupon_templates',
    key: 'id',
    required: ['name', 'coupon_type', 'value', 'valid_days'],
    fields: {
      name: 'text',
      coupon_type: ['fixed', 'percent'],
      value: 'money',
      min_amount: 'money',
      category_id: 'integer',
      valid_days: 'integer',
      total_quota: 'integer',
      is_enabled: 'boolean',
    },
    nullable: ['category_id', 'total_quota'],
  },
  levels: {
    table: 'grade_levels',
    key: 'level',
    required: ['level', 'name', 'min_score'],
    fields: { level: 'integer', name: 'text', min_score: 'integer', recommend_weight: 'weight' },
  },
  privileges: {
    table: 'grade_privileges',
    key: 'id',
    required: ['min_level', 'name', 'privilege_key'],
    fields: {
      min_level: 'integer',
      name: 'text',
      content: 'text',
      icon_url: 'url',
      privilege_key: 'text',
    },
    nullable: ['content', 'icon_url'],
  },
  tasks: {
    table: 'grade_tasks',
    key: 'id',
    required: ['task_key', 'name', 'score'],
    fields: {
      task_key: 'text',
      name: 'text',
      score: 'integer',
      repeatable: 'boolean',
      jump_url: 'url',
    },
    nullable: ['jump_url'],
  },
  configs: {
    table: 'app_configs',
    key: 'key',
    required: ['key', 'value'],
    fields: { key: 'text', value: 'json', description: 'text' },
    nullable: ['description'],
  },
};

function catalog(kind: string) {
  if (!Object.hasOwn(catalogs, kind)) throw new ApiError(40001, '配置类型无效');
  return catalogs[kind];
}

function valid(field: Field, value: unknown) {
  if (Array.isArray(field)) return typeof value === 'string' && field.includes(value);
  switch (field) {
    case 'text':
      return typeof value === 'string' && value.trim().length > 0 && value.length <= 500;
    case 'url':
      return (
        typeof value === 'string' &&
        value.length <= 2048 &&
        /^(https?:\/\/[^\s]+|\/(?!\/)[^\s]*)$/i.test(value)
      );
    case 'integer':
      return (
        typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 2147483647
      );
    case 'money':
      return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
    case 'weight':
      return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 99.99;
    case 'boolean':
      return typeof value === 'boolean';
    case 'date':
      return (
        typeof value === 'string' &&
        /^\d{4}-\d{2}-\d{2}T/.test(value) &&
        Number.isFinite(Date.parse(value))
      );
    case 'json':
      return JSON.stringify(value).length <= 16000;
    default:
      return false;
  }
}

const configIntegers = new Set([
  'min_withdraw',
  'withdraw_daily_max',
  'withdraw_daily_count',
  'withdraw_fee',
  'order_payment_timeout_minutes',
  'order_accept_timeout_minutes',
  'order_cancel_partial_rate_bps',
  'contact_unlock_coins',
  'withdraw_fee_fixed',
  'order_auto_confirm_hours',
]);

function validateRow(kind: string, row: Record<string, unknown>) {
  if (kind === 'banners' && new Date(String(row.end_at)) <= new Date(String(row.start_at))) {
    throw new ApiError(40001, '结束时间须晚于开始时间');
  }
  if (
    kind === 'coupons' &&
    (Number(row.value) <= 0 ||
      Number(row.valid_days) <= 0 ||
      (row.coupon_type === 'percent' && Number(row.value) > 10000))
  ) {
    throw new ApiError(40001, '优惠金额、折扣或有效期无效');
  }
  if (kind !== 'configs') return;
  const key = String(row.key);
  if (!/^[a-z][a-z0-9_]{0,63}$/.test(key)) throw new ApiError(40001, '配置键无效');
  if (['platform_fee_rate', 'withdraw_fee_rate'].includes(key)) {
    try {
      basisPoints(row.value);
    } catch {
      throw new ApiError(40001, '费率应在 0 到 1 之间，最多四位小数');
    }
  }
  if (configIntegers.has(key) && !valid('money', row.value))
    throw new ApiError(40001, '配置值须为非负整数');
  if (key === 'order_cancel_partial_rate_bps' && Number(row.value) > 10000)
    throw new ApiError(40001, '退费比例最多为 10000');
  if (
    key === 'feature_flags' &&
    (!row.value ||
      typeof row.value !== 'object' ||
      Array.isArray(row.value) ||
      Object.values(row.value).some((value) => typeof value !== 'boolean'))
  )
    throw new ApiError(40001, '功能开关须由布尔值组成');
}

@Injectable()
export class AdminCatalog {
  constructor(
    private readonly db: Database,
    private readonly audit: AdminAudit,
  ) {}

  async list(kind: string, limit: number, after?: string) {
    const spec = catalog(kind);
    if (after) this.validateKey(spec, after);
    const column = sql.ref(spec.key);
    const result = await sql<Record<string, unknown>>`
      select * from ${sql.table(spec.table)}
      ${after ? sql`where ${column} > ${after}` : sql``}
      order by ${column} limit ${limit + 1}`.execute(this.db);
    return {
      items: result.rows.slice(0, limit),
      next_cursor: result.rows.length > limit ? String(result.rows[limit - 1][spec.key]) : null,
    };
  }

  async save(actor: AdminActor, kind: string, values: Record<string, unknown>, key?: string) {
    const spec = catalog(kind);
    const entries = Object.entries(values);
    if (key !== undefined) this.validateKey(spec, key);
    if (
      !entries.length ||
      (key === undefined && spec.required.some((field) => !Object.hasOwn(values, field)))
    ) {
      throw new ApiError(40001, '请填写必填配置');
    }
    for (const [name, value] of entries) {
      const field = spec.fields[name];
      if (
        !Object.hasOwn(spec.fields, name) ||
        (key !== undefined && name === spec.key) ||
        (!((spec.nullable ?? []).includes(name) && value === null) && !valid(field, value))
      ) {
        throw new ApiError(40001, '配置字段或值无效');
      }
    }
    const table = sql.table(spec.table);
    const bind = (name: string, value: unknown) =>
      spec.fields[name] === 'json' ? sql`${JSON.stringify(value)}::jsonb` : sql`${value}`;
    const column = sql.ref(spec.key);
    try {
      return await this.db.transaction().execute(async (tx) => {
        if (kind === 'categories') {
          await sql`select pg_advisory_xact_lock(12039302)`.execute(tx);
          if (key && values.parent_id !== undefined && values.parent_id !== null) {
            const cycle = await sql`with recursive ancestors as (
              select id, parent_id from skill_categories where id = ${values.parent_id}
              union select c.id, c.parent_id from skill_categories c join ancestors a on a.parent_id = c.id
            ) select id from ancestors where id = ${key}`.execute(tx);
            if (cycle.rows.length) throw new ApiError(40001, '上级分类不可形成循环');
          }
        }
        const saved =
          key === undefined
            ? await sql<
                Record<string, unknown>
              >`insert into ${table} (${sql.join(entries.map(([name]) => sql.ref(name)))})
              values (${sql.join(entries.map(([name, value]) => bind(name, value)))}) returning *`.execute(
                tx,
              )
            : await sql<Record<string, unknown>>`update ${table} set
              ${sql.join(entries.map(([name, value]) => sql`${sql.ref(name)} = ${bind(name, value)}`))}
              ${kind === 'configs' ? sql`, updated_at = now()` : sql``}
              where ${column} = ${key} returning *`.execute(tx);
        const row = saved.rows[0];
        if (!row) throw new ApiError(40001, '配置不存在');
        validateRow(kind, row);
        await this.audit.record(
          tx,
          actor,
          key === undefined ? 'catalog_create' : 'catalog_update',
          kind,
          String(row[spec.key]),
        );
        return row;
      });
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === '23505') throw new ApiError(40901, '该配置已存在');
      if (code === '23503' || code === '22003' || code === '22008' || code === '23514')
        throw new ApiError(40001, '配置关联或数值无效');
      throw error;
    }
  }

  private validateKey(spec: Catalog, key: string) {
    const ok =
      spec.key === 'key'
        ? /^[a-z][a-z0-9_]{0,63}$/.test(key)
        : /^\d{1,10}$/.test(key) && Number(key) <= (spec.key === 'level' ? 32767 : 2147483647);
    if (!ok) throw new ApiError(40001, '配置编号无效');
  }
}
