import { Injectable } from '@nestjs/common';
import { Database } from '../../common/database';
import { ApiError } from '../../common/http';
import { allowInteraction } from '../../common/relationships';
import { ContentAudit } from '../../providers/content-audit.provider';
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
    otherPerson(dto.from_id, dto.to_id);
    return this.db.transaction().execute(async (tx) => {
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
      if ((await this.audit.audit('text', dto.text)) !== 'pass')
        throw new ApiError(46002, '消息未通过内容审核');
      return { allow: true };
    });
  }
}
