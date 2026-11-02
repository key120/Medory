-- 记录入队及最近一次认领的开始时间，供服务端判定过期 processing。
-- 旧任务保持 NULL：created_at 不是认领时间，不能据此抢占仍可能运行的任务。
ALTER TABLE documents ADD COLUMN parse_started_at INTEGER;
