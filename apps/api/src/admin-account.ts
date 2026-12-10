import { readFileSync } from 'node:fs';
import { Database } from './common/database';
import { derivePassword, encryptField, hashField } from './common/field-crypto';
import { decodeTotpSecret } from './modules/admin/totp';

async function main() {
  const [, , command, username, role] = process.argv;
  if (
    !username ||
    !/^[a-z][a-z0-9_.-]{1,63}$/.test(username) ||
    !(
      (command === 'create' &&
        role &&
        ['super_admin', 'reviewer', 'finance', 'support'].includes(role)) ||
      (command === 'rotate' && role === undefined)
    )
  ) {
    throw new Error('Usage: admin-account.js create username role | rotate username');
  }
  const [password, secret, extra] = readFileSync(0, 'utf8').trimEnd().split('\n');
  if (
    !password ||
    password.length < 16 ||
    password.length > 128 ||
    !secret ||
    extra !== undefined
  ) {
    throw new Error(
      'Provide a 16–128 character password and a Base32 TOTP secret on separate lines',
    );
  }
  decodeTotpSecret(secret);
  const passwordHash = await derivePassword(password);
  const totpSecret = encryptField(secret);
  const db = new Database();
  try {
    await db.transaction().execute(async (tx) => {
      if (command === 'rotate') {
        const admin = await tx
          .updateTable('admin_accounts')
          .where('username', '=', username)
          .set({ password_hash: passwordHash, totp_secret_enc: totpSecret, last_totp_step: null })
          .returning('user_id')
          .executeTakeFirst();
        if (!admin) throw new Error('Admin account was not found');
        await tx
          .updateTable('admin_sessions')
          .set({ revoked_at: new Date() })
          .where('admin_id', '=', admin.user_id)
          .where('revoked_at', 'is', null)
          .execute();
        return;
      }
      const user = await tx
        .insertInto('users')
        .values({
          phone_enc: encryptField(`admin:${username}`),
          phone_hash: hashField('admin-identity', username),
          nickname: username,
          role: 'admin',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await tx
        .insertInto('admin_accounts')
        .values({
          user_id: user.id,
          username,
          role: role!,
          password_hash: passwordHash,
          totp_secret_enc: totpSecret,
        })
        .execute();
    });
    console.log('Admin credentials saved');
  } finally {
    await db.destroy();
  }
}

void main().catch((error: unknown) => {
  // Database error details may contain the values being written.
  console.error(
    error instanceof Error && !('code' in error) ? error.message : 'Admin account operation failed',
  );
  process.exitCode = 1;
});
