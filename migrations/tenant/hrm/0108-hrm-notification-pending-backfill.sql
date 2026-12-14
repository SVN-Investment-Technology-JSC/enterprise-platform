SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

-- Thông báo "cần xử lý" tạo trước khi có dấu pendingAction (đơn HRM cần duyệt, phiếu thu chi cần duyệt, đến lượt / nhắc hạn
-- bước quy trình) không bao giờ được xoá khi việc xong. Việc đã xong thì xoá (trừ số chưa đọc), việc còn chờ thì gắn dấu để lần
-- xử lý tới tự xoá. Chạy lại an toàn: chỉ đụng thông báo chưa có dấu.
DO $$
DECLARE
  t text;
  hrm_tables text[] := ARRAY['leave_requests','ot_requests','business_trip_requests','shift_change_requests','attendance_corrections',
                             'salary_advance_requests','profile_corrections','absence_requests','custom_requests'];
  union_sql text := '';
BEGIN
  IF to_regclass('notification_schema.notifications') IS NULL THEN
    RETURN;
  END IF;

  CREATE TEMP TABLE backfill_pending (
    id uuid PRIMARY KEY,
    ref text NOT NULL,
    kind text NOT NULL,
    event_id text,
    done boolean NOT NULL
  ) ON COMMIT DROP;

  -- Đơn HRM: source_id = <requestId>:<eventId>; xong khi đơn không còn chờ duyệt (hoặc đã bị xoá).
  FOREACH t IN ARRAY hrm_tables LOOP
    IF to_regclass('hrm_schema.' || t) IS NOT NULL THEN
      union_sql := union_sql || CASE WHEN union_sql = '' THEN '' ELSE ' UNION ALL ' END
        || format('SELECT id, status::text AS status FROM hrm_schema.%I', t);
    END IF;
  END LOOP;
  IF union_sql <> '' THEN
    EXECUTE format($q$
      INSERT INTO backfill_pending (id, ref, kind, event_id, done)
      SELECT n.id, 'hrm_request:' || split_part(n.source_id, ':', 1), 'approval', NULLIF(split_part(n.source_id, ':', 2), ''),
             COALESCE(r.status NOT IN ('PENDING','PEER_CONFIRMED'), true)
        FROM notification_schema.notifications n
        LEFT JOIN (%s) r ON r.id::text = split_part(n.source_id, ':', 1)
       WHERE n.source_type = 'hrm_approval' AND NOT (n.data ? 'pendingRef')
         AND split_part(n.source_id, ':', 1) ~* '^[0-9a-f-]{36}$'
      ON CONFLICT DO NOTHING
    $q$, union_sql);
  END IF;

  -- Phiếu thu chi: source_id = <voucherId>:<eventId>; xong khi phiếu không còn chờ duyệt.
  IF to_regclass('finance_schema.vouchers') IS NOT NULL THEN
    INSERT INTO backfill_pending (id, ref, kind, event_id, done)
    SELECT n.id, 'finance_voucher:' || split_part(n.source_id, ':', 1), 'approval', NULLIF(split_part(n.source_id, ':', 2), ''),
           COALESCE(v.status <> 'PENDING', true)
      FROM notification_schema.notifications n
      LEFT JOIN finance_schema.vouchers v ON v.id::text = split_part(n.source_id, ':', 1)
     WHERE n.source_type = 'finance_approval' AND NOT (n.data ? 'pendingRef')
       AND split_part(n.source_id, ':', 1) ~* '^[0-9a-f-]{36}$'
    ON CONFLICT DO NOTHING;
  END IF;

  -- Quy trình: đến lượt (source_id = <instanceId>:<stepId>:<eventId>) và nhắc hạn (<instanceId>:<stepId>:warning|breached).
  -- Xong khi hồ sơ không còn chạy hoặc đã sang bước khác.
  IF to_regclass('procedure_schema.instances') IS NOT NULL THEN
    INSERT INTO backfill_pending (id, ref, kind, event_id, done)
    SELECT n.id, 'procedure_instance:' || split_part(n.source_id, ':', 1),
           CASE WHEN n.source_type = 'procedure_sla' THEN 'sla' ELSE 'assignment' END,
           NULLIF(split_part(n.source_id, ':', 3), ''),
           COALESCE(i.status <> 'running' OR i.current_step_id IS DISTINCT FROM split_part(n.source_id, ':', 2)::uuid, true)
      FROM notification_schema.notifications n
      LEFT JOIN procedure_schema.instances i ON i.id::text = split_part(n.source_id, ':', 1)
     WHERE NOT (n.data ? 'pendingRef')
       AND ((n.source_type = 'procedure_instance' AND n.data->>'eventType' = 'procedure.assignment.created')
            OR n.source_type = 'procedure_sla')
       AND split_part(n.source_id, ':', 1) ~* '^[0-9a-f-]{36}$'
       AND split_part(n.source_id, ':', 2) ~* '^[0-9a-f-]{36}$'
    ON CONFLICT DO NOTHING;
  END IF;

  -- Việc còn chờ: gắn dấu để lần duyệt / chuyển bước tới tự xoá.
  UPDATE notification_schema.notifications n
     SET data = n.data || jsonb_build_object('pendingRef', b.ref, 'pendingKind', b.kind)
                      || CASE WHEN b.event_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('pendingEventId', b.event_id) END,
         updated_at = now()
    FROM backfill_pending b
   WHERE b.id = n.id AND NOT b.done;

  -- Việc đã xong: xoá thông báo và bản ghi phát của nó, trừ số chưa đọc của từng người.
  DELETE FROM notification_schema.notification_events e
   USING backfill_pending b
   WHERE b.done AND e.notification_id = b.id;

  WITH removed AS (
    DELETE FROM notification_schema.notifications n
     USING backfill_pending b
     WHERE b.done AND n.id = b.id
    RETURNING n.user_id, (n.read_at IS NULL) AS unread
  ), per_user AS (
    SELECT user_id, count(*) FILTER (WHERE unread) AS unread FROM removed GROUP BY user_id
  )
  UPDATE notification_schema.user_state s
     SET unread_count = greatest(0, s.unread_count - p.unread),
         last_sequence = s.last_sequence + 1,
         updated_at = now()
    FROM per_user p
   WHERE s.user_id = p.user_id;
END $$;
