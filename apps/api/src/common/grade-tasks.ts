import { sql, type Transaction } from 'kysely';
import type { DB } from './database.generated';

export async function awardGradeTask(
  tx: Transaction<DB>,
  userId: string,
  key: string,
  eventId: string,
) {
  const task = await tx
    .selectFrom('grade_tasks')
    .selectAll()
    .where('task_key', '=', key)
    .executeTakeFirst();
  if (!task || task.score <= 0) return;
  await tx
    .insertInto('user_grades')
    .values({ user_id: userId })
    .onConflict((c) => c.column('user_id').doNothing())
    .execute();
  const grade = await tx
    .selectFrom('user_grades')
    .select('score')
    .where('user_id', '=', userId)
    .forUpdate()
    .executeTakeFirstOrThrow();
  if (!task.repeatable) {
    const prior = await tx
      .selectFrom('user_task_records')
      .select('id')
      .where('user_id', '=', userId)
      .where('task_id', '=', task.id)
      .executeTakeFirst();
    if (prior) return;
  }
  const awarded = await tx
    .insertInto('user_task_records')
    .values({
      user_id: userId,
      task_id: task.id,
      score: task.score,
      event_key: eventId,
    })
    .onConflict((c) => c.columns(['user_id', 'task_id', 'event_key']).doNothing())
    .returning('id')
    .executeTakeFirst();
  if (!awarded) return;
  const score = grade.score + task.score;
  await tx
    .updateTable('user_grades')
    .set({
      score,
      level: sql<number>`(select level from grade_levels where min_score <= ${score} order by min_score desc, level desc limit 1)`,
      updated_at: new Date(),
    })
    .where('user_id', '=', userId)
    .execute();
}
