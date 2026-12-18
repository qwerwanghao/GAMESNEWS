-- Counts only. No alert evaluation, queue work or delivery.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL statement_timeout = '10s';
SET LOCAL TIME ZONE 'Asia/Shanghai';
SELECT now() AS checked_at,
  (SELECT value #>> '{content.process,since}' FROM settings WHERE key='alerts.state') AS processing_alert_since,
  count(*) FILTER (WHERE processing_state='new' AND discovered_at < now()-interval '2 hours') AS overdue,
  count(*) FILTER (WHERE processing_state='failed') AS failed,
  count(*) FILTER (WHERE processing_state='failed' AND discovered_at >= '2026-12-18 11:45+08') AS failed_new_discoveries,
  count(*) FILTER (WHERE processing_state='failed' AND processing_retry_at IS NOT NULL) AS failed_with_retry,
  max(discovered_at) AS last_discovery FROM articles;
SELECT status, count(*) AS total, min(updated_at) AS oldest,
  count(*) FILTER (WHERE updated_at >= '2026-12-18 11:45+08') AS changed_since_cutoff FROM receipts
WHERE status IN ('received','pending','unknown') GROUP BY status;
SELECT count(DISTINCT r.subject) AS rejected_revisions,
  count(DISTINCT r.subject) FILTER (WHERE a.processing_state='failed') AS failed,
  count(DISTINCT r.subject) FILTER (WHERE a.processing_state='blocked') AS blocked,
  count(DISTINCT r.subject) FILTER (WHERE p.visibility='public') AS review_public,
  count(DISTINCT r.subject) FILTER (WHERE r.updated_at >= '2026-12-18 11:45+08') AS rejected_since_cutoff,
  count(DISTINCT r.subject) FILTER (WHERE r.updated_at >= '2026-12-18 11:45+08' AND a.processing_state='failed') AS failed_since_cutoff
FROM receipts r JOIN articles a ON r.subject='article:'||a.id||'@'||a.revision
LEFT JOIN publications p ON p.article_id=a.id
WHERE r.status='failed' AND r.service IN ('llm','zhipu')
  AND r.error ~ '^(llm|zhipu) HTTP 400: \{"code":"(1301|contentFilter)","message":"[^"]*不安全或敏感内容[^"]*"\}$';
SELECT s.id, s.enabled, s.fail_count, s.last_ok_at, s.next_fetch_at,
  count(*) FILTER (WHERE f.status='ok') AS ok_72h,
  count(*) FILTER (WHERE f.status='failed') AS failed_72h,
  coalesce(sum(f.new_count),0) AS new_72h,
  count(*) FILTER (WHERE f.detail ? 'sitemapFailures') AS partial_maps_72h
FROM sources s LEFT JOIN fetch_runs f ON f.source_id=s.id AND f.started_at > now()-interval '72 hours'
WHERE s.id IN ('rss-droid-gamers','rss-techspot','rss-pocket-tactics','web-riot-games','rss-chuapp','json-genshin-official')
   OR (s.enabled AND s.fail_count >= 5)
GROUP BY s.id ORDER BY s.id;
SELECT count(*) FILTER (WHERE kind='daily' AND key='2026-12-11') AS target,
  count(*) FILTER (WHERE kind='daily' AND key>'2026-12-11') AS later_daily,
  max(key) FILTER (WHERE kind='daily') AS latest_daily,
  (SELECT count(*) FROM job_runs WHERE job='reports.compose' AND status='failed'
    AND error='Error: reports: daily:2026-12-11 failed') AS failed_attempts,
  (SELECT count(*) FROM articles WHERE discovered_at < '2026-12-11 08:00+08') AS discovered_before_cutoff,
  (SELECT count(*) FROM articles WHERE backfill AND timeline_at >= '2026-12-10 08:00+08'
    AND timeline_at < '2026-12-11 08:00+08') AS archive_only,
  (SELECT count(*) FROM publications WHERE visibility='public' AND eligible AND NOT backfill
    AND score IS NOT NULL AND (NOT selected OR visible_after <= '2026-12-11 08:00+08')
    AND timeline_at >= '2026-12-10 08:00+08' AND timeline_at < '2026-12-11 08:00+08') AS judged
FROM reports;
ROLLBACK;
