-- psql -X. Preview by default. Stop ALL writers and verify the backup before applying.
\set ON_ERROR_STOP on
\if :{?apply}
\else
  \set apply false
\endif
\if :apply
  \if :{?digest}
  \else
    \echo Missing preview digest.
    DO $$ BEGIN RAISE EXCEPTION 'Preview required'; END $$;
  \endif
  SELECT :'digest' ~ '^[0-9a-f]{64}$' AS valid_digest
  \gset
  \if :valid_digest
  \else
    DO $$ BEGIN RAISE EXCEPTION 'Invalid preview digest'; END $$;
  \endif
  BEGIN;
  SET LOCAL lock_timeout = '1s';
  LOCK TABLE articles, analyses, publications, receipts, receipt_attempts, audit_log IN SHARE ROW EXCLUSIVE MODE;
\else
  BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
\endif
SET LOCAL TIME ZONE 'UTC';
SET LOCAL statement_timeout = '15s';
WITH rejected AS (
  SELECT a.id, a.revision, a.updated_at, a.processing_error, 'article:' || a.id || '@' || a.revision AS subject
  FROM articles a
  WHERE a.processing_state = 'failed' AND a.processing_retry_at IS NULL AND a.processing_queued_at IS NULL
    AND NOT EXISTS (SELECT FROM analyses m WHERE m.article_id = a.id AND m.input_revision = a.revision)
    AND NOT EXISTS (SELECT FROM publications p WHERE p.article_id = a.id)
    AND EXISTS (
      SELECT FROM receipts r WHERE r.subject = 'article:' || a.id || '@' || a.revision
        AND r.service = 'llm' AND r.model = 'glm-5.3-flash' AND r.status = 'failed'
        AND r.updated_at < '2026-12-18 11:45+08' AND r.error = a.processing_error
        AND r.purpose IN ('prefilter_article','structure_article','summarize_article')
        AND r.error ~ '^llm HTTP 400: \{"code":"1301","message":"系统检测到[^"]*不安全或敏感内容[^"]*"\}$'
    )
    AND NOT EXISTS (SELECT FROM receipts r WHERE r.subject = 'article:' || a.id || '@' || a.revision
      AND r.status IN ('pending','unknown'))
), partial AS (
  SELECT r.id, r.updated_at FROM receipts r JOIN rejected a USING (subject)
  WHERE r.status = 'received' AND r.completed_at IS NULL AND r.updated_at < '2026-12-18 11:45+08'
    AND r.purpose IN ('prefilter_article','score_article','structure_article')
), manifest AS (
  SELECT count(DISTINCT a.id) AS n, (SELECT count(*) FROM partial) AS m,
    encode(sha256(convert_to(coalesce(string_agg(jsonb_build_array(a.subject, a.updated_at, r.id,
      r.status, r.service, r.model, r.purpose, r.updated_at, r.error)::text, E'\n' ORDER BY r.id), ''), 'UTF8')), 'hex') AS fingerprint
  FROM rejected a JOIN receipts r USING (subject)
)
\if :apply
, blocked AS (
  UPDATE articles a SET processing_state = 'blocked', processing_error = NULL FROM rejected b
  WHERE (SELECT fingerprint = :'digest' AND n = 11 AND m = 23 FROM manifest)
    AND NOT EXISTS (SELECT FROM audit_log WHERE reason='1301/20261218')
    AND a.id = b.id AND a.revision = b.revision AND a.processing_state = 'failed'
  RETURNING b.subject, a.id, a.revision, b.processing_error
), decisions AS (
  INSERT INTO analyses(article_id, input_revision, origin, relevance, selected, output, receipt_ids)
  SELECT b.id, b.revision, 'rule', 'block', false, '{"contentBlocked":true}',
    ARRAY(SELECT r.id FROM receipts r JOIN partial p USING (id) WHERE r.subject = b.subject ORDER BY r.id)
  FROM blocked b RETURNING id, article_id, input_revision
), closed AS (
  UPDATE receipts r SET status = 'completed', completed_at = now(), updated_at = now()
  FROM partial p WHERE EXISTS (SELECT FROM blocked) AND r.id = p.id AND r.status = 'received' RETURNING r.id, p.updated_at
), logged AS (
  INSERT INTO audit_log(actor, action, subject, reason, before, after)
  SELECT current_user, 'article.block', 'content:' || b.id, '1301/20261218',
    jsonb_build_object('state','failed','processing_error',b.processing_error),
    jsonb_build_object('state','blocked','analysis',d.id,'revision',b.revision,'digest',:'digest')
  FROM decisions d JOIN blocked b ON b.id=d.article_id
  UNION ALL
  SELECT current_user, 'receipt.close', 'receipt:' || id, '1301/20261218', jsonb_build_object('status','received','updated_at',updated_at),
    jsonb_build_object('status','completed','completed_at',now(),'digest',:'digest') FROM closed RETURNING action
)
SELECT count(*) FILTER (WHERE action='article.block') AS articles, count(*) FILTER (WHERE action='receipt.close') AS receipts,
  (SELECT n FROM manifest) AS candidates FROM logged
\gset
-- In the same locked transaction verify both a fresh write and a claimed replay.
-- Reconstruct the reviewed manifest from current rows plus the audited before-images.
WITH batch AS (
  SELECT * FROM audit_log WHERE reason='1301/20261218'
), decisions AS (
  SELECT a.id, a.updated_at, 'article:' || a.id || '@' || a.revision AS subject, m.receipt_ids
  FROM batch l JOIN articles a ON l.subject='content:' || a.id
  JOIN analyses m ON m.id=(l.after->>'analysis')::bigint AND m.article_id=a.id AND m.input_revision=a.revision
  WHERE l.action='article.block' AND l.after->>'digest'=:'digest' AND l.after->>'state'='blocked'
    AND l.before->>'state'='failed' AND l.after->>'revision'=a.revision::text
    AND a.processing_state='blocked' AND a.processing_error IS NULL
    AND a.processing_retry_at IS NULL AND a.processing_queued_at IS NULL
    AND m.origin='rule' AND m.relevance='block' AND NOT m.selected AND m.output @> '{"contentBlocked":true}'
    AND NOT EXISTS (SELECT FROM analyses newer WHERE newer.article_id=a.id AND newer.input_revision=a.revision AND newer.id<>m.id)
    AND NOT EXISTS (SELECT FROM publications p WHERE p.article_id=a.id AND p.visibility<>'withdrawn')
    AND EXISTS (SELECT FROM receipts r WHERE r.subject='article:' || a.id || '@' || a.revision
      AND r.status='failed' AND r.error=l.before->>'processing_error' AND r.error LIKE 'llm HTTP 400: {"code":"1301",%')
), closed AS (
  SELECT r.id, (l.before->>'updated_at')::timestamptz AS original_time
  FROM batch l JOIN receipts r ON l.subject='receipt:' || r.id
  JOIN decisions d ON r.subject=d.subject AND r.id=ANY(d.receipt_ids)
  WHERE l.action='receipt.close' AND l.after->>'digest'=:'digest' AND l.before->>'status'='received'
    AND l.after->>'status'='completed' AND r.status='completed'
    AND r.updated_at=r.completed_at AND r.completed_at=(l.after->>'completed_at')::timestamptz
), proof AS (
  SELECT encode(sha256(convert_to(string_agg(jsonb_build_array(d.subject, d.updated_at, r.id,
    CASE WHEN c.id IS NULL THEN r.status ELSE 'received' END, r.service, r.model, r.purpose,
    coalesce(c.original_time,r.updated_at), r.error)::text, E'\n' ORDER BY r.id), 'UTF8')), 'hex') AS fingerprint
  FROM decisions d JOIN receipts r USING (subject) LEFT JOIN closed c ON c.id=r.id
)
SELECT (SELECT count(*) FROM batch)=34 AND (SELECT count(DISTINCT id) FROM decisions)=11
  AND (SELECT sum(cardinality(receipt_ids)) FROM decisions)=23 AND (SELECT count(DISTINCT id) FROM closed)=23
  AND coalesce((SELECT fingerprint FROM proof)=:'digest', false)
  AND ((:candidates=11 AND :articles=11 AND :receipts=23) OR (:candidates=0 AND :articles=0 AND :receipts=0)) AS expected
\gset
\if :expected
  \echo :articles articles :receipts receipts
  COMMIT;
\else
  ROLLBACK;
  DO $$ BEGIN RAISE EXCEPTION 'Preview changed or counts differ, rolled back'; END $$;
\endif
\else
SELECT n AS articles, m AS receipts, fingerprint FROM manifest;
ROLLBACK;
\endif
