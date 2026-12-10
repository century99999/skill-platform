import { Injectable } from '@nestjs/common';
import { sql, type Selectable, type Transaction } from 'kysely';
import { Database } from '../../common/database';
import type { DB, IdentityVerifications } from '../../common/database.generated';
import { decryptField, encryptField, hashField } from '../../common/field-crypto';
import { ApiError } from '../../common/http';
import { FaceVerification } from '../../providers/face.provider';
import { Storage } from '../../providers/storage.provider';
import { requireAdultCard } from './id-card';
import type { CertificationDto, FaceStartDto } from './identity.dto';

const sessionSeconds = 20 * 60;
type Verification = Selectable<IdentityVerifications>;
type FinalResult =
  | { status: 'passed'; livenessScore?: string; photo?: Buffer }
  | { status: 'failed' | 'expired'; reason: string };

@Injectable()
export class IdentityService {
  constructor(
    private readonly db: Database,
    private readonly face: FaceVerification,
    private readonly storage: Storage,
  ) {}

  async status(userId: string) {
    const [verification, certifications] = await Promise.all([
      this.db
        .selectFrom('identity_verifications')
        .select(['status', 'created_at', 'verified_at', 'fail_reason'])
        .where('user_id', '=', userId)
        .orderBy(sql<boolean>`status = 'passed'`, 'desc')
        .orderBy('created_at', 'desc')
        .orderBy('id', 'desc')
        .executeTakeFirst(),
      this.db
        .selectFrom('user_certifications')
        .select(['cert_type', 'status'])
        .where('user_id', '=', userId)
        .orderBy('created_at', 'desc')
        .orderBy('id', 'desc')
        .execute(),
    ]);

    const faceStatus =
      verification?.status === 'pending' && this.expired(verification.created_at)
        ? 'expired'
        : (verification?.status ?? 'unverified');
    const qualifications = certifications.filter(({ cert_type }) => cert_type === 'qualification');
    return {
      real_name: { status: faceStatus, verified_at: verification?.verified_at ?? null },
      face: {
        status: faceStatus,
        launch_supported: this.face.provider.verifyRedirect !== undefined,
      },
      zhima_credit: {
        status:
          certifications.find(({ cert_type }) => cert_type === 'zhima_credit')?.status ??
          'unverified',
      },
      qualifications: {
        total: qualifications.length,
        pending: qualifications.filter(({ status }) => status === 'pending').length,
        approved: qualifications.filter(({ status }) => status === 'approved').length,
      },
    };
  }

  async start(userId: string, body: FaceStartDto) {
    const realName = body.real_name.trim();
    if (!realName) throw new ApiError(40001, '请输入证件姓名');
    const idCard = requireAdultCard(body.id_card);
    const hash = hashField('id-card', idCard);

    return this.db.transaction().execute(async (tx) => {
      await this.lockActiveUser(tx, userId);
      const verified = await tx
        .selectFrom('identity_verifications')
        .select('id')
        .where('user_id', '=', userId)
        .where('status', '=', 'passed')
        .executeTakeFirst();
      if (verified) throw new ApiError(40901, '本账号已完成实名认证');

      const { bizToken, launchUrl, callbackState } = await this.face.provider.start({
        realName,
        idCard,
      });
      await tx
        .insertInto('identity_verifications')
        .values({
          user_id: userId,
          real_name_enc: encryptField(realName),
          id_card_enc: encryptField(idCard),
          id_card_hash: hash,
          provider: this.face.provider.vendor,
          biz_token: bizToken,
          callback_state: callbackState ?? null,
        })
        .execute();
      return {
        biz_token: bizToken,
        expires_in: sessionSeconds,
        ...(launchUrl ? { launch_url: launchUrl } : {}),
      };
    });
  }

  async finish(bizToken: string, userId?: string) {
    return this.complete({ bizToken, userId });
  }

  async redirect(state: unknown) {
    const callbackState = this.face.provider.verifyRedirect?.(state);
    if (!callbackState) throw new ApiError(40101, '人脸回跳签名无效');
    return this.complete({ callbackState });
  }

  private async complete(input: { bizToken: string; userId?: string } | { callbackState: string }) {
    let query = this.db.selectFrom('identity_verifications').selectAll();
    if ('callbackState' in input) query = query.where('callback_state', '=', input.callbackState);
    else {
      query = query.where('biz_token', '=', input.bizToken);
      if (input.userId) query = query.where('user_id', '=', input.userId);
    }
    const current = await query.executeTakeFirst();
    if (!current) throw new ApiError(40001, '核验凭证无效');
    if (current.status !== 'pending') return this.toResult(current);

    let result: FinalResult;
    if (this.expired(current.created_at)) {
      result = { status: 'expired', reason: '核验已过期，请重新开始' };
    } else {
      if (current.provider !== this.face.provider.vendor)
        throw new ApiError(40901, '请重新发起核验');
      const reported = await this.face.provider.queryResult({
        bizToken: current.biz_token,
        realName: decryptField(current.real_name_enc),
        idCard: decryptField(current.id_card_enc),
      });
      if (reported.status === 'pending') return this.toResult(current);
      result = reported;
    }

    return this.db.transaction().execute(async (tx) => {
      await this.lockActiveUser(tx, current.user_id);
      const previous = await tx
        .selectFrom('identity_verifications')
        .selectAll()
        .where('id', '=', current.id)
        .forUpdate()
        .executeTakeFirstOrThrow();
      if (previous.status !== 'pending') return this.toResult(previous);

      const outcome =
        result.status === 'passed' ? await this.checkUniqueness(tx, previous, result) : result;
      const photoRef =
        outcome.status === 'passed' && outcome.photo
          ? await this.storage.saveIdentityPhoto(current.id, outcome.photo)
          : null;
      const saved = await tx
        .updateTable('identity_verifications')
        .set({
          status: outcome.status,
          face_photo_ref: photoRef,
          verified_at: outcome.status === 'passed' ? new Date() : null,
          liveness_score: outcome.status === 'passed' ? (outcome.livenessScore ?? null) : null,
          fail_reason: outcome.status !== 'passed' ? outcome.reason : null,
        })
        .where('id', '=', current.id)
        .where('status', '=', 'pending')
        .returningAll()
        .executeTakeFirstOrThrow();

      if (outcome.status === 'passed') {
        await tx
          .insertInto('user_certifications')
          .values({
            user_id: current.user_id,
            cert_type: 'real_name',
            title: '已实名',
            status: 'approved',
          })
          .onConflict((conflict) =>
            conflict.columns(['user_id', 'cert_type', 'title']).doUpdateSet({
              status: 'approved',
            }),
          )
          .execute();
      }
      return this.toResult(saved);
    });
  }

  async submitCertification(userId: string, body: CertificationDto) {
    const title = body.title.trim();
    if (!title) throw new ApiError(40001, '请输入资质名称');
    await this.storage.checkQualification(userId, body.proof_url);
    return this.db.transaction().execute(async (tx) => {
      await this.lockActiveUser(tx, userId);
      const certification = await tx
        .insertInto('user_certifications')
        .values({
          user_id: userId,
          cert_type: 'qualification',
          title,
          proof_url: body.proof_url,
        })
        .onConflict((conflict) => conflict.columns(['user_id', 'cert_type', 'title']).doNothing())
        .returning(['id', 'cert_type', 'title', 'proof_url', 'status', 'created_at'])
        .executeTakeFirst();
      if (!certification) throw new ApiError(40901, '已有同名资质认证记录');

      await tx
        .insertInto('content_audits')
        .values({
          biz_type: 'certification',
          biz_id: certification.id,
          content_type: 'image',
          content_ref: body.proof_url,
          machine_result: 'review',
        })
        .execute();
      return this.signQualification(certification);
    });
  }

  async certifications(userId: string) {
    const rows = await this.db
      .selectFrom('user_certifications')
      .select(['id', 'cert_type', 'title', 'status', 'proof_url', 'expires_at', 'created_at'])
      .where('user_id', '=', userId)
      .where('cert_type', '=', 'qualification')
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .execute();
    return rows.map((row) => this.signQualification(row));
  }

  private signQualification<T extends { proof_url: string | null }>(row: T) {
    return { ...row, proof_url: row.proof_url ? this.storage.privateReadUrl(row.proof_url) : null };
  }

  private async lockActiveUser(tx: Transaction<DB>, userId: string) {
    const user = await tx
      .selectFrom('users')
      .select('status')
      .where('id', '=', userId)
      .forUpdate()
      .executeTakeFirst();
    if (user?.status !== 'active') throw new ApiError(40901, '当前账号状态无法认证');
  }

  private async checkUniqueness(
    tx: Transaction<DB>,
    record: Verification,
    result: FinalResult,
  ): Promise<FinalResult> {
    await sql`select pg_advisory_xact_lock(hashtextextended(${`identity:${record.id_card_hash}`}, 0))`.execute(
      tx,
    );

    const existing = await tx
      .selectFrom('identity_verifications')
      .select('user_id')
      .where('status', '=', 'passed')
      .where((eb) =>
        eb.or([eb('id_card_hash', '=', record.id_card_hash), eb('user_id', '=', record.user_id)]),
      )
      .executeTakeFirst();
    if (!existing) return result;
    return {
      status: 'failed',
      reason: existing.user_id === record.user_id ? '本账号已完成实名认证' : '该证件已完成实名绑定',
    };
  }

  private expired(createdAt: Date) {
    return createdAt.getTime() + sessionSeconds * 1000 <= Date.now();
  }

  private toResult(row: Verification) {
    return { status: row.status, verified_at: row.verified_at, fail_reason: row.fail_reason };
  }
}
