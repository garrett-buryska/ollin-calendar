import { FormEvent, useState } from "react";
import {
  CalendarTask,
  TASK_PRIORITY_BADGES,
  TASK_PRIORITY_LABELS,
  TaskInput,
  TaskPriority,
} from "../types/calendar";

interface TaskInboxProps {
  tasks: CalendarTask[];
  onCreateTask: (input: TaskInput) => Promise<void>;
  onUpdateTask: (id: string, input: TaskInput) => Promise<void>;
  onToggleTaskComplete: (task: CalendarTask) => Promise<void>;
  onDeleteTask: (id: string) => Promise<void>;
  onUnscheduleTask: (task: CalendarTask) => Promise<void>;
  onStartTaskDrag?: (task: CalendarTask) => void;
  onEndTaskDrag?: () => void;
}

export function TaskInbox({
  tasks,
  onCreateTask,
  onUpdateTask,
  onToggleTaskComplete,
  onDeleteTask,
  onUnscheduleTask,
  onStartTaskDrag,
  onEndTaskDrag,
}: TaskInboxProps) {
  const [formOpen, setFormOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<CalendarTask | null>(null);
  const [title, setTitle] = useState("");
  const [priority, setPriority] = useState<TaskPriority>("medium");
  const [dueDate, setDueDate] = useState("");
  const [durationMinutes, setDurationMinutes] = useState(30);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function openCreate() {
    setEditingTask(null);
    setTitle("");
    setPriority("medium");
    setDueDate("");
    setDurationMinutes(30);
    setError(null);
    setFormOpen(true);
  }

  function openEdit(task: CalendarTask) {
    setEditingTask(task);
    setTitle(task.title);
    setPriority(task.priority);
    setDueDate(task.due_date ?? "");
    setDurationMinutes(task.duration_minutes);
    setError(null);
    setFormOpen(true);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) {
      setError("Task title is required");
      return;
    }
    if (!Number.isFinite(durationMinutes) || durationMinutes < 1 || durationMinutes > 1440) {
      setError("Duration must be between 1 and 1440 minutes");
      return;
    }
    const mins = Math.round(durationMinutes);
    setSaving(true);
    setError(null);
    try {
      const payload: TaskInput = {
        title: trimmed,
        priority,
        due_date: dueDate.trim() || null,
        duration_minutes: mins,
      };
      if (editingTask) {
        await onUpdateTask(editingTask.id, payload);
      } else {
        await onCreateTask(payload);
      }
      setFormOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save task");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-label="Tasks" className="space-y-3 border-t border-[var(--border-subtle)] pt-4">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
          Tasks
        </h3>
        <button
          type="button"
          onClick={openCreate}
          className="text-xs font-medium text-[var(--accent)] hover:underline"
        >
          + New Task
        </button>
      </div>

      {formOpen && (
        <form
          onSubmit={handleSubmit}
          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 space-y-2.5"
        >
          {error && <div className="text-xs text-rose-700">{error}</div>}
          <div>
            <label htmlFor="task-title" className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
              Task title
            </label>
            <input
              id="task-title"
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Review weekly plan"
              className="w-full px-2.5 py-1.5 text-xs bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-md"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label htmlFor="task-priority" className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                Task priority
              </label>
              <select
                id="task-priority"
                value={priority}
                onChange={(e) => setPriority(e.target.value as TaskPriority)}
                className="w-full px-2 py-1.5 text-xs bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-md"
              >
                {Object.entries(TASK_PRIORITY_LABELS).map(([val, label]) => (
                  <option key={val} value={val}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="task-duration" className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                Task duration
              </label>
              <input
                id="task-duration"
                type="number"
                min={1}
                max={1440}
                value={durationMinutes}
                onChange={(e) => setDurationMinutes(Number(e.target.value))}
                className="w-full px-2 py-1.5 text-xs bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-md"
              />
            </div>
          </div>

          <div>
            <label htmlFor="task-due-date" className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
              Task due date
            </label>
            <input
              id="task-due-date"
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              className="w-full px-2 py-1.5 text-xs bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-md"
            />
          </div>

          <div className="flex items-center justify-end gap-1.5 pt-1">
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              className="px-2 py-1 text-xs rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-2.5 py-1 text-xs font-medium rounded bg-stone-900 text-white hover:bg-stone-800 disabled:opacity-50"
            >
              {editingTask ? "Save Task" : "Create Task"}
            </button>
          </div>
        </form>
      )}

      {tasks.length === 0 ? (
        <p className="text-xs text-[var(--text-muted)]">No tasks yet. Drag a task onto the grid to schedule a Time Block.</p>
      ) : (
        <ul className="space-y-1.5">
          {tasks.map((task) => (
            <li
              key={task.id}
              data-task-id={task.id}
              draggable
              onDragStart={(e) => {
                if (e.dataTransfer) {
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData(
                    "application/x-ollin-task",
                    JSON.stringify({ id: task.id, duration_minutes: task.duration_minutes }),
                  );
                  e.dataTransfer.setData("text/plain", task.id);
                }
                onStartTaskDrag?.(task);
              }}
              onDragEnd={() => onEndTaskDrag?.()}
              className={`group rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-2 py-1.5 cursor-grab active:cursor-grabbing ${
                task.completed ? "opacity-65" : ""
              }`}
            >
              <div className="flex items-start gap-2">
                <input
                  type="checkbox"
                  aria-label={`Complete ${task.title}`}
                  checked={task.completed}
                  onChange={() => void onToggleTaskComplete(task)}
                  className="mt-0.5 rounded border-stone-300 cursor-pointer"
                />
                <div className="min-w-0 flex-1">
                  <div className={`text-xs font-medium truncate ${task.completed ? "line-through text-[var(--text-muted)]" : "text-[var(--text-primary)]"}`}>
                    {task.title}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1 text-[10px]">
                    <span className={`px-1.5 py-0.2 rounded font-medium ${TASK_PRIORITY_BADGES[task.priority]}`}>
                      {TASK_PRIORITY_LABELS[task.priority]}
                    </span>
                    <span className="text-[var(--text-muted)]">{task.duration_minutes}m</span>
                    {task.due_date && (
                      <span className="text-[var(--text-muted)]">Due {task.due_date}</span>
                    )}
                    {task.scheduled_start && (
                      <span
                        className="px-1 rounded bg-[var(--accent)]/10 text-[var(--accent)] font-medium"
                        title="Scheduled as Time Block"
                      >
                        Scheduled
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0">
                  {task.scheduled_start && (
                    <button
                      type="button"
                      aria-label={`Unschedule ${task.title}`}
                      onClick={() => void onUnscheduleTask(task)}
                      className="px-1 text-[10px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      title="Remove Time Block"
                    >
                      ×
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label={`Edit ${task.title}`}
                    onClick={() => openEdit(task)}
                    className="px-1 text-[10px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete ${task.title}`}
                    onClick={() => void onDeleteTask(task.id)}
                    className="px-1 text-[10px] text-rose-700 hover:underline"
                  >
                    Del
                  </button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
