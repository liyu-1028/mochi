//! 自我状态库 Schema 版本迁移框架（向前兼容，拒绝未知高版本）。

use serde_json::{Map, Value};

use super::schema::{SelfState, CURRENT_SCHEMA_VERSION};

/// 将原始 JSON 值迁移并反序列化为最新 `SelfState`。
/// 返回 `(state, migrated_from)`：若发生版本迁移则 `migrated_from = Some(old_ver)`。
pub fn migrate_value(
    mut raw: Value,
    fallback_now_ms: i64,
) -> Result<(SelfState, Option<u32>), String> {
    let obj = raw
        .as_object_mut()
        .ok_or_else(|| "状态文件根节点不是 JSON 对象".to_string())?;

    let detected_version = match obj.get("version") {
        None | Some(Value::Null) => 0,
        Some(v) => v
            .as_u64()
            .and_then(|n| u32::try_from(n).ok())
            .ok_or_else(|| format!("非法 version 字段：{v}"))?,
    };

    if detected_version > CURRENT_SCHEMA_VERSION {
        return Err(format!(
            "状态版本 v{detected_version} 高于当前支持版本 v{CURRENT_SCHEMA_VERSION}"
        ));
    }

    let migrated_from = if detected_version < CURRENT_SCHEMA_VERSION {
        Some(detected_version)
    } else {
        None
    };

    let mut current = detected_version;
    while current < CURRENT_SCHEMA_VERSION {
        match current {
            0 => migrate_v0_to_v1(obj, fallback_now_ms),
            other => return Err(format!("缺少从 v{other} 出发的迁移路径")),
        }
        current += 1;
    }

    let state: SelfState =
        serde_json::from_value(raw).map_err(|err| format!("反序列化状态失败：{err}"))?;
    Ok((state, migrated_from))
}

/// v0（无 version 或缺时间戳的早期草稿）→ v1。
fn migrate_v0_to_v1(obj: &mut Map<String, Value>, fallback_now_ms: i64) {
    obj.insert("version".to_string(), Value::from(CURRENT_SCHEMA_VERSION));
    obj.entry("updatedAtMs".to_string())
        .or_insert_with(|| Value::from(fallback_now_ms));
    let updated = obj
        .get("updatedAtMs")
        .and_then(Value::as_i64)
        .unwrap_or(fallback_now_ms);
    obj.entry("lastSeenAtMs".to_string())
        .or_insert_with(|| Value::from(updated));
}
