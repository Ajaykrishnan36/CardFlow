package records

import (
	"context"
	"time"

	"github.com/google/uuid"
)

// sweepTaskReminders sends each task's "Remind me" once, to the task's owner (or whoever added
// it when it has no owner), when the time comes. A completed task is not reminded.
func (h *Handler) sweepTaskReminders(ctx context.Context) {
	if specFor("tasks") == nil {
		return
	}
	rows, err := h.store.Pool.Query(ctx, `SELECT id, workspace_id, name, custom->>'reminderAt', COALESCE(owner_id, created_by) FROM crm.object_records
		WHERE object_key = 'tasks' AND deleted_at IS NULL AND COALESCE(status, '') NOT IN ('completed', 'cancelled', 'deferred')
		  AND NULLIF(custom->>'reminderAt', '')::timestamptz <= now() AND NULLIF(custom->>'reminderAt', '')::timestamptz > now() - interval '7 days'
		  AND COALESCE(custom->>'remindedAt', '') IS DISTINCT FROM custom->>'reminderAt' LIMIT 1000`)
	if err != nil {
		return
	}
	type due struct {
		id, ws   uuid.UUID
		name, at string
		to       *uuid.UUID
	}
	var list []due
	for rows.Next() {
		var d due
		if rows.Scan(&d.id, &d.ws, &d.name, &d.at, &d.to) == nil {
			list = append(list, d)
		}
	}
	rows.Close()
	for _, d := range list {
		tag, err := h.store.Pool.Exec(ctx, `UPDATE crm.object_records SET custom = custom || jsonb_build_object('remindedAt', custom->>'reminderAt')
			WHERE id = $1 AND COALESCE(custom->>'remindedAt', '') IS DISTINCT FROM custom->>'reminderAt'`, d.id)
		if err != nil || tag.RowsAffected() != 1 || d.to == nil {
			continue
		}
		b, ok := businessOf(ctx, h.store.Pool, d.ws)
		if !ok {
			continue
		}
		when := d.at
		if t, ok := parseWhen(d.at); ok {
			when = t.In(ist).Format(time.Kitchen)
		}
		h.notify(ctx, h.store.Pool, d.ws, *d.to, "task.reminder", "Reminder: "+d.name, "Due reminder set for "+when, b.link("tasks/"+d.id.String()), nil)
	}
}
