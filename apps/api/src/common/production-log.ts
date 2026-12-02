import type { LoggerService } from '@nestjs/common';

export function redactLog(text: string) {
  return text
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[redacted]')
    .replace(
      /(["']?(?:[\w-]*(?:token|secret|password|signature)|authorization|id[_-]?card|identity[_-]?number|mobile|phone|bank[_-]?account|bank[_-]?card)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;}]+)/gi,
      '$1[redacted]',
    )
    .replace(/(?<!\d)\d{17}[0-9xX](?!\d)/g, '[redacted]')
    .replace(/(?<!\d)(?:\+?86[ -]?)?1[3-9]\d{9}(?!\d)/g, '[redacted]')
    .replace(/(?<!\d)(?:\d[ -]?){13,19}(?!\d)/g, '[redacted]')
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+(?::[^\s/@]+)?@/gi, '$1[redacted]@');
}

export function writeProductionLog(
  level: string,
  message: string,
  fields: {
    context?: string;
    request_id?: string;
    user_id?: string;
    method?: string;
    route?: string;
    status?: number;
    duration_ms?: number;
  } = {},
) {
  const line = JSON.stringify({
    timestamp: new Date().toISOString(),
    level,
    ...fields,
    context: fields.context ? redactLog(fields.context) : undefined,
    message: redactLog(message),
  });
  if (level === 'error' || level === 'fatal') process.stderr.write(`${line}\n`);
  else process.stdout.write(`${line}\n`);
}

export class ProductionLogger implements LoggerService {
  log(message: unknown, ...args: unknown[]) {
    this.write('info', message, args);
  }
  error(message: unknown, ...args: unknown[]) {
    this.write('error', message, args);
  }
  warn(message: unknown, ...args: unknown[]) {
    this.write('warn', message, args);
  }
  debug(message: unknown, ...args: unknown[]) {
    this.write('debug', message, args);
  }
  verbose(message: unknown, ...args: unknown[]) {
    this.write('trace', message, args);
  }
  fatal(message: unknown, ...args: unknown[]) {
    this.write('fatal', message, args);
  }

  private write(level: string, message: unknown, args: unknown[]) {
    const context = args.at(-1);
    writeProductionLog(level, typeof message === 'string' ? message : 'Application event', {
      context: typeof context === 'string' && /^[\w.-]{1,80}$/.test(context) ? context : undefined,
    });
  }
}
