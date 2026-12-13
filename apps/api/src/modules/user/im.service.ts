import { Injectable } from '@nestjs/common';
import { Database } from '../../common/database';
import { ApiError } from '../../common/http';
import { allowInteraction } from '../../common/relationships';
import { ContentAudit } from '../../providers/content-audit.provider';
import { enqueuePush } from '../../providers/push.provider';
import { SocialProviders } from '../../providers/social.providers';
import { lockActivePeople, otherPerson } from './user-access';
import type { ImCallbackDto } from './user.dto';

@Injectable()
export class ImService {
  constructor(
    private readonly db: Database,
    private readonly providers: SocialProviders,
    private readonly audit: ContentAudit,
  ) {}

  sign(user: string) {
    return this.providers.im.sign(user);
  }

  async callback(dto: ImCallbackDto, raw: Buffer, signature: string) {
    await this.providers.im.verifyCallback(raw, signature);
    return this.allowMessage(dto);
  }

  async tencentCallback(query: Record<string, unknown>, body: unknown) {
    try {
      const message = this.providers.im.readTencentCallback?.(query, body);
      if (!message) throw new ApiError(40101, 'IM 回调签名无效');
      if (message.type === 'before') await this.allowMessage(message);
      else if (message.sent && process.env.PUSH_PROVIDER === 'real') {
        await this.db.transaction().execute(async (tx) => {
          otherPerson(message.from_id, message.to_id);
          await lockActivePeople(tx, message.from_id, message.to_id);
          await allowInteraction(tx, message.from_id, message.to_id);
          await enqueuePush(
            tx,
            `message:${message.key}:${message.to_id}`,
            message.to_id,
            'message',
          );
        });
      }
      return { ActionStatus: 'OK', ErrorCode: 0, ErrorInfo: '' };
    } catch {
      return { ActionStatus: 'OK', ErrorCode: 1, ErrorInfo: '消息未获准发送' };
    }
  }

  private async allowMessage(dto: ImCallbackDto & { image?: string }) {
    otherPerson(dto.from_id, dto.to_id);
    const result = await this.db.transaction().execute(async (tx) => {
      await lockActivePeople(tx, dto.from_id, dto.to_id);
      await allowInteraction(tx, dto.from_id, dto.to_id);
      const setting = await tx
        .selectFrom('user_settings')
        .select('allow_stranger_msg')
        .where('user_id', '=', dto.to_id)
        .executeTakeFirst();
      if (setting?.allow_stranger_msg === false) {
        const follower = await tx
          .selectFrom('follows')
          .select('followee_id')
          .where('follower_id', '=', dto.to_id)
          .where('followee_id', '=', dto.from_id)
          .executeTakeFirst();
        if (!follower) throw new ApiError(40302, '收件人关闭了陌生消息');
      }
      const pending = await this.audit.submission(
        tx,
        { scope: 'im', user: dto.from_id, target: dto.to_id },
        dto.image ? 'image' : 'text',
        dto.image ?? dto.text,
      );
      if (pending) return pending;
      return { allow: true };
    });
    if (result instanceof ApiError) throw result;
    return result;
  }
}
