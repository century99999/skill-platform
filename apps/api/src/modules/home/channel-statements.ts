import { gunzipSync } from 'node:zlib';
import { unzipSync } from 'fflate';
import { yuanToCents } from '../../providers/alipay-pay';

type Fields = Record<string, string>;

export type StatementLine = {
  kind: 'payment' | 'refund';
  reference: string;
  amount: bigint;
  providerId: string;
};

const maxExtracted = 64 * 1024 * 1024;

function csvLine(input: string) {
  const cells: string[] = [];
  let value = '';
  let quoted = false;
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (char === '"' && quoted && input[index + 1] === '"') {
      value += char;
      index += 1;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (char === ',' && !quoted) {
      cells.push(clean(value));
      value = '';
    } else {
      value += char;
    }
  }
  if (quoted) throw new Error('Invalid statement CSV');
  cells.push(clean(value));
  return cells;
}

function clean(value: string) {
  return value.trim().replace(/^`/, '').trim();
}

function rows(input: string, isHeader: (fields: string[]) => boolean): Fields[] {
  const lines = input.replace(/^\uFEFF/, '').split(/\r?\n/);
  let headers: string[] | undefined;
  const records: Fields[] = [];
  for (const line of lines) {
    if (!line.trim() || line.startsWith('#')) continue;
    if (/^(总交易单数|总分账单数|总笔数|合计|总计)/.test(line) && headers) break;
    const fields = csvLine(line);
    if (!headers) {
      if (isHeader(fields)) headers = fields;
      continue;
    }
    if (fields.length !== headers.length) throw new Error('Invalid statement CSV row length');
    records.push(Object.fromEntries(headers.map((header, index) => [header, fields[index]])));
  }
  if (!headers) throw new Error('Missing statement CSV header');
  return records;
}

function decode(bytes: Uint8Array) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('gb18030', { fatal: true }).decode(bytes);
  }
}

function amount(value: string | undefined) {
  const number = yuanToCents(value);
  if (number <= 0n) throw new Error('Invalid statement amount');
  return number;
}

function tradeId(value: string | undefined) {
  if (!value || !/^[A-Za-z0-9_-]{1,64}$/.test(value))
    throw new Error('Invalid statement identifiers');
  return value;
}

export function readWechatTradeBill(bytes: Buffer): StatementLine[] {
  const data =
    bytes[0] === 31 && bytes[1] === 139
      ? gunzipSync(bytes, { maxOutputLength: maxExtracted })
      : bytes;
  const lines = rows(
    decode(data),
    (fields) => fields.includes('商户订单号') && fields.includes('交易状态'),
  );
  return lines.flatMap((line): StatementLine[] => {
    if (!line['商户订单号']?.startsWith('p_')) return [];
    if (line['交易状态'] === 'SUCCESS')
      return [
        {
          kind: 'payment',
          reference: tradeId(line['商户订单号']),
          amount: amount(line['订单金额']),
          providerId: tradeId(line['微信订单号']),
        },
      ];
    if (line['交易状态'] === 'REFUND' && line['退款状态'] === 'SUCCESS')
      return [
        {
          kind: 'refund',
          reference: tradeId(line['商户退款单号']),
          amount: amount(line['申请退款金额']),
          providerId: tradeId(line['微信退款单号']),
        },
      ];
    return [];
  });
}

export function readWechatSplitBill(bytes: Buffer) {
  const data =
    bytes[0] === 31 && bytes[1] === 139
      ? gunzipSync(bytes, { maxOutputLength: maxExtracted })
      : bytes;
  const names = ['商户分账单号', '商户分账单编号'];
  const lines = rows(decode(data), (fields) => names.some((name) => fields.includes(name)));
  return lines.flatMap((line) => {
    const reference = line['商户分账单号'] ?? line['商户分账单编号'];
    if (!reference?.startsWith('s_order_')) return [];
    return [
      {
        kind: 'split' as const,
        reference: tradeId(reference),
        amount: amount(line['分账金额'] ?? line['分账金额（元）'] ?? line['分账金额(元)']),
        providerId: tradeId(line['微信分账单号'] ?? line['微信分账单编号']),
      },
    ];
  });
}

export function readAlipayTradeBill(bytes: Buffer): StatementLine[] {
  let extracted = 0;
  const data = unzipSync(bytes, {
    filter(file) {
      if (!file.name.endsWith('.csv') || /(?:汇总|summary)/i.test(file.name)) return false;
      extracted += file.originalSize;
      if (extracted > maxExtracted) throw new Error('Alipay statement exceeds size limit');
      return true;
    },
  });
  if (!Object.keys(data).length) throw new Error('Alipay statement missing detail CSV');
  const lines = Object.values(data).flatMap((item) =>
    rows(decode(item), (fields) => fields.includes('商户订单号') && fields.includes('业务类型')),
  );
  return lines.flatMap((line): StatementLine[] => {
    if (!line['商户订单号']?.startsWith('p_')) return [];
    if (line['业务类型'] === '交易')
      return [
        {
          kind: 'payment',
          reference: tradeId(line['商户订单号']),
          amount: amount(line['订单金额（元）'] ?? line['订单金额(元)']),
          providerId: tradeId(line['支付宝交易号']),
        },
      ];
    if (line['业务类型'] === '退款')
      return [
        {
          kind: 'refund',
          reference: tradeId(line['商户退款单号'] ?? line['商户业务号'] ?? line['业务流水号']),
          amount: amount((line['订单金额（元）'] ?? line['订单金额(元)'])?.replace(/^-/, '')),
          providerId: '',
        },
      ];
    return [];
  });
}

type AppleSale = { sku: string; units: bigint; returned: boolean };

export function readAppleSalesReport(bytes: Buffer): AppleSale[] {
  const decoded =
    bytes[0] === 31 && bytes[1] === 139
      ? gunzipSync(bytes, { maxOutputLength: maxExtracted })
      : bytes;
  const [header, ...rows] = decode(decoded).trimEnd().split(/\r?\n/);
  const fields = header.replace(/^\uFEFF/, '').split('\t');
  const sku = fields.indexOf('SKU');
  const units = fields.indexOf('Units');
  if (sku < 0 || units < 0) throw new Error('Invalid Apple sales report header');
  return rows.filter(Boolean).map((line) => {
    const cells = line.split('\t');
    const number = cells[units];
    if (!cells[sku] || !/^-?\d{1,15}$/.test(number ?? ''))
      throw new Error('Invalid Apple sales report row');
    const count = BigInt(number);
    return { sku: cells[sku], units: count < 0n ? -count : count, returned: count < 0n };
  });
}
