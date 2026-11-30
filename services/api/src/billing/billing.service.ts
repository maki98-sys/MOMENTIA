import { ForbiddenException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';

@Injectable()
export class BillingService {
  constructor(private readonly db: DatabaseService) {}

  private assertModerator(moderatorId: string) {
    const moderators = (process.env.MOMENTIA_MODERATOR_USER_IDS || '')
      .split(',').map(value => value.trim()).filter(Boolean);
    if (!moderators.includes(moderatorId)) {
      throw new ForbiddenException('Platform moderator permission is required.');
    }
  }

  async listPlans() {
    const result = await this.db.query(
      `SELECT code,display_name,monthly_price_minor,currency,
              storage_quota_bytes,max_upload_bytes,features
       FROM subscription_plans
       WHERE is_public=true
       ORDER BY monthly_price_minor,code`,
    );
    return result.rows;
  }

  async listOperationsPlans(moderatorId: string) {
    this.assertModerator(moderatorId);
    const result = await this.db.query(
      `SELECT id,code,display_name,monthly_price_minor,currency,
              storage_quota_bytes,max_upload_bytes,features,is_public,
              created_at,updated_at
       FROM subscription_plans
       ORDER BY monthly_price_minor,code`,
    );
    return result.rows;
  }

  async getEntitlements(userId: string) {
    const result = await this.db.query(
      `SELECT p.code plan_code,p.display_name plan_name,p.monthly_price_minor,
              p.currency,p.storage_quota_bytes,p.max_upload_bytes,p.features,
              COALESCE(s.status,'active') subscription_status,
              s.current_period_end,s.cancel_at_period_end,
              COALESCE(usage.used_bytes,0)::bigint used_bytes,
              COALESCE(usage.asset_count,0)::int asset_count,
              COALESCE(usage.pending_bytes,0)::bigint pending_bytes,
              COALESCE(usage.ready_bytes,0)::bigint ready_bytes
       FROM subscription_plans p
       LEFT JOIN LATERAL (
         SELECT us.status,us.current_period_end,us.cancel_at_period_end,us.plan_id
         FROM user_subscriptions us
         WHERE us.user_id=$1
           AND us.status IN ('trialing','active','past_due')
           AND (us.current_period_end IS NULL OR us.current_period_end>now())
         ORDER BY CASE us.status WHEN 'active' THEN 0 WHEN 'trialing' THEN 1 ELSE 2 END,
                  us.created_at DESC
         LIMIT 1
       ) s ON s.plan_id=p.id
       LEFT JOIN LATERAL (
         SELECT (
                  COALESCE(sum(a.size_bytes),0)
                  + COALESCE((SELECT sum(v.size_bytes)
                              FROM media_variants v
                              JOIN media_assets va ON va.id=v.media_asset_id
                              WHERE va.owner_id=$1 AND va.status<>'deleted'),0)
                )::bigint used_bytes,
                count(*)::int asset_count,
                (
                  COALESCE(sum(a.size_bytes) FILTER (WHERE a.status IN ('pending','quarantined','processing')),0)
                  + COALESCE((SELECT sum(v.size_bytes)
                              FROM media_variants v
                              JOIN media_assets va ON va.id=v.media_asset_id
                              WHERE va.owner_id=$1 AND va.status IN ('pending','quarantined','processing')),0)
                )::bigint pending_bytes,
                (
                  COALESCE(sum(a.size_bytes) FILTER (WHERE a.status='ready'),0)
                  + COALESCE((SELECT sum(v.size_bytes)
                              FROM media_variants v
                              JOIN media_assets va ON va.id=v.media_asset_id
                              WHERE va.owner_id=$1 AND va.status='ready'),0)
                )::bigint ready_bytes
         FROM media_assets a
         WHERE a.owner_id=$1 AND a.status<>'deleted'
       ) usage ON true
       WHERE p.code=COALESCE(
         (SELECT sp.code FROM subscription_plans sp WHERE sp.id=s.plan_id),
         'free'
       )`,
      [userId],
    );
    if ((result.rowCount ?? 0) === 0) return null;
    const row = result.rows[0];
    const quota = BigInt(String(row.storage_quota_bytes));
    const used = BigInt(String(row.used_bytes));
    const remaining = quota > used ? quota - used : 0n;
    return {
      ...row,
      storage_quota_bytes: quota.toString(),
      used_bytes: used.toString(),
      remaining_bytes: remaining.toString(),
      asset_count: Number(row.asset_count),
      pending_bytes: BigInt(String(row.pending_bytes)).toString(),
      ready_bytes: BigInt(String(row.ready_bytes)).toString(),
      storage_usage_percent: quota > 0n
        ? Math.min(100, Number((used * 10000n) / quota) / 100)
        : 0,
      features: row.features ?? {},
    };
  }

  async listMySubscriptions(userId: string) {
    const result = await this.db.query(
      `SELECT us.id,us.status,us.current_period_start,us.current_period_end,
              us.cancel_at_period_end,us.created_at,us.updated_at,
              p.code AS plan_code,p.display_name AS plan_name,
              p.monthly_price_minor,p.currency
       FROM user_subscriptions us
       JOIN subscription_plans p ON p.id=us.plan_id
       WHERE us.user_id=$1
       ORDER BY us.created_at DESC,us.id DESC
       LIMIT 100`,
      [userId],
    );
    return result.rows;
  }


  async getSubscriptionBreakdown(moderatorId: string) {
    this.assertModerator(moderatorId);
    const result = await this.db.query(
      `SELECT p.code AS plan_code,p.display_name AS plan_name,
              us.status,count(*)::text AS subscription_count
       FROM user_subscriptions us
       JOIN subscription_plans p ON p.id=us.plan_id
       GROUP BY p.code,p.display_name,us.status
       ORDER BY p.code,us.status`,
    );
    return result.rows.map(row => ({
      plan_code: row.plan_code,
      plan_name: row.plan_name,
      status: row.status,
      subscription_count: String(row.subscription_count),
    }));
  }

  async getOperationsSummary(moderatorId:string) {
    this.assertModerator(moderatorId);
    const result=await this.db.query(
      `SELECT
         (SELECT count(*)::bigint FROM user_subscriptions)::text subscription_count,
         (SELECT count(*)::bigint FROM user_subscriptions WHERE status='active')::text active_subscriptions,
         (SELECT count(*)::bigint FROM user_subscriptions WHERE status='trialing')::text trialing_subscriptions,
         (SELECT count(*)::bigint FROM user_subscriptions WHERE status='past_due')::text past_due_subscriptions,
         (SELECT count(*)::bigint FROM user_subscriptions WHERE status IN ('cancelled','expired'))::text ended_subscriptions,
         (SELECT count(*)::bigint FROM billing_webhook_events WHERE processing_status IN ('received','failed'))::text webhook_pending,
         (SELECT count(*)::bigint FROM billing_webhook_events WHERE processing_status='processing')::text webhook_processing,
         (SELECT count(*)::bigint FROM billing_webhook_events WHERE processing_status='dead_letter')::text webhook_dead_letter,
         (SELECT count(*)::bigint FROM media_assets WHERE status<>'deleted')::text media_assets,
         (SELECT (COALESCE(sum(a.size_bytes),0)+COALESCE((SELECT sum(v.size_bytes) FROM media_variants v JOIN media_assets va ON va.id=v.media_asset_id WHERE va.status<>'deleted'),0))::text
            FROM media_assets a WHERE a.status<>'deleted') storage_bytes`,
    );
    const row=result.rows[0]??{};
    return Object.fromEntries(Object.entries(row).map(([key,value])=>[key,String(value??'0')]));
  }
}
