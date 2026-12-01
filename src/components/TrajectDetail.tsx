"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import TrajectGoals from "./TrajectGoals";

type Goal = {
  id: number;
  title: string;
  description: string;
  bloomLevel: string | null;
  scope: string;
  parentGoalId?: number | null;
  parentGoal?: { id: number; title: string } | null;
};
type Module = {
  id: number;
  title: string;
  description: string | null;
  weeks: number;
  order: number;
  assignmentMode: string;
  goals: Goal[];
  lessons: Lesson[];
  assignments: Assignment[];
};
type Assignment = { id: number; title: string; description: string; type: string; aiGenerated: boolean };
type FinalProposal = { moduleId: number; title: string; description: string; criteria: string; fromAi: boolean };
type LessonGoalProposal = {
  moduleId: number;
  lessons: {
    lessonId: number;
    lessonNumber: number;
    lessonTitle: string;
    goals: { title: string; description: string; bloomLevel?: string; parentGoalId?: number | null }[];
  }[];
};
type Lesson = {
  id: number;
  number: number;
  numberInModule: number;
  week: number;
  title: string;
  date: string | null;
  durationMin: number;
  introduction: string | null;
  activities: string | null;
  materials: string | null;
  assessment: string | null;
  aiGenerated: boolean;
  goals: { learningGoalId: number; learningGoal: Goal }[];
  assignments: Assignment[];
};
type Traject = {
  id: number;
  title: string;
  subject: string;
  cohort: string | null;
  periodStart: string;
  periodEnd: string;
  lessonsPerWeek: number;
  lessonDurationMin: number;
  goals: Goal[];
  qualificationFile: { title: string; goals: Goal[]; kerntaken: { id: number; code: string; title: string; werkprocessen: { id: number; code: string; title: string }[] }[] } | null;
  modules: Module[];
};

const fmt = (d: string | null) => (d ? new Date(d).toLocaleDateString("nl-NL") : "geen datum");

export default function TrajectDetail({ traject }: { traject: Traject }) {
  const router = useRouter();
  const [modules, setModules] = useState(traject.modules);
  const [trajectGoals, setTrajectGoals] = useState(traject.goals);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [newModule, setNewModule] = useState({ title: "", description: "", weeks: "6" });
  const [finalProposal, setFinalProposal] = useState<FinalProposal | null>(null);
  const [moduleGoalSel, setModuleGoalSel] = useState<Record<number, number[] | null>>({});
  const [moduleContext, setModuleContext] = useState<Record<number, string>>({});
  const [lessonGoalProposal, setLessonGoalProposal] = useState<LessonGoalProposal | null>(null);

  const totalWeeks = modules.reduce((s, m) => s + m.weeks, 0);
  const totalLessons = modules.reduce((s, m) => s + m.lessons.length, 0);

  const trajectGoalList = trajectGoals.map((g) => ({ ...g, scope: "TRAJECT" }));
  const generalGoals = (traject.qualificationFile?.goals || []).map((g) => ({ ...g, scope: "GENERAL" }));
  const goalUsage: Record<number, { lessonId: number; lessonNumber: number }[]> = {};
  for (const m of modules) {
    for (const l of m.lessons) {
      for (const lg of l.goals) {
        (goalUsage[lg.learningGoalId] ||= []).push({ lessonId: l.id, lessonNumber: l.number });
      }
    }
  }

  async function api(url: string, method: string, body?: unknown) {
    const res = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Actie mislukt.");
    return data;
  }

  async function reload() {
    const res = await fetch(`/api/trajects/${traject.id}`);
    router.refresh();
    if (res.ok) {
      const data = await res.json();
      setModules(data.traject.modules);
    }
  }

  async function addModule(e: React.FormEvent) {
    e.preventDefault();
    if (!newModule.title) return;
    setError(null);
    try {
      await api("/api/modules", "POST", { trajectId: traject.id, ...newModule });
      setNewModule({ title: "", description: "", weeks: "6" });
      await reload();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function deleteModule(id: number) {
    setError(null);
    try {
      await api(`/api/modules?id=${id}`, "DELETE");
      setModules((prev) => prev.filter((m) => m.id !== id));
      await reload();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function updateModule(id: number, patch: Record<string, unknown>) {
    setError(null);
    try {
      await api("/api/modules", "PATCH", { id, ...patch });
      await reload();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function linkModuleGoal(goalId: number, parentGoalId: string) {
    setError(null);
    try {
      await api("/api/goals", "PATCH", { id: goalId, parentGoalId: parentGoalId ? Number(parentGoalId) : null });
      await reload();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  function toggleModuleGoal(moduleId: number, goalId: number) {
    setModuleGoalSel((prev) => {
      const all = trajectGoals.map((g) => g.id);
      const base = prev[moduleId] ?? all;
      const next = base.includes(goalId) ? base.filter((x) => x !== goalId) : [...base, goalId];
      return { ...prev, [moduleId]: next.length === all.length ? null : next };
    });
  }

  async function generateModuleGoals(moduleId: number) {
    setBusy(`module-${moduleId}`);
    setError(null);
    try {
      const sel = moduleGoalSel[moduleId] ?? null;
      const data = await api("/api/ai/generate", "POST", {
        kind: "module-goals",
        moduleId,
        subject: traject.subject,
        context: moduleContext[moduleId] || "",
        goalIds: sel ?? undefined,
      });
      let sourceGoals = trajectGoals.length ? trajectGoals : traject.qualificationFile?.goals || [];
      if (sel) sourceGoals = sourceGoals.filter((g) => sel.includes(g.id));
      for (const g of data.goals) {
        const parentGoalId =
          typeof g.parentGoalIndex === "number" ? sourceGoals[g.parentGoalIndex]?.id ?? null : null;
        await api("/api/goals", "POST", {
          scope: "MODULE",
          moduleId,
          trajectId: traject.id,
          title: g.title,
          description: g.description,
          bloomLevel: g.bloomLevel || null,
          parentGoalId,
        });
      }
      await reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function updateLesson(lessonId: number, patch: Record<string, unknown>) {
    await api(`/api/lessons/${lessonId}`, "PATCH", patch);
    await reload();
  }

  async function generateFinalAssignment(m: Module) {
    setBusy(`final-${m.id}`);
    setError(null);
    try {
      const data = await api("/api/ai/generate", "POST", {
        kind: "final-assignment",
        moduleId: m.id,
        context: moduleContext[m.id] || "",
      });
      setFinalProposal({
        moduleId: m.id,
        title: data.assignment.title || "",
        description: data.assignment.description || "",
        criteria: data.assignment.criteria || "",
        fromAi: true,
      });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function saveFinalProposal(p: FinalProposal) {
    setError(null);
    try {
      await api("/api/assignments", "POST", {
        moduleId: p.moduleId,
        title: p.title,
        description: p.description + (p.criteria ? `\n\nBeoordelingscriteria:\n${p.criteria}` : ""),
        type: "eindopdracht",
        aiGenerated: p.fromAi === true,
      });
      setFinalProposal(null);
      await reload();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function deleteAnyAssignment(id: number) {
    await api(`/api/assignments?id=${id}`, "DELETE");
    await reload();
  }

  async function generateLessonGoals(m: Module) {
    setBusy(`lesson-goals-${m.id}`);
    setError(null);
    try {
      const data = await api("/api/ai/generate", "POST", {
        kind: "lesson-goals",
        moduleId: m.id,
        context: moduleContext[m.id] || "",
      });
      const lessons = (data.lessons || []).map(
        (l: { lessonId: number; goals: LessonGoalProposal["lessons"][number]["goals"] }) => {
          const les = m.lessons.find((x) => x.id === l.lessonId);
          return {
            lessonId: l.lessonId,
            lessonNumber: les?.numberInModule ?? 0,
            lessonTitle: les?.title ?? "",
            goals: l.goals || [],
          };
        }
      );
      setLessonGoalProposal({ moduleId: m.id, lessons });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  function editLessonGoalProposal(lessonId: number, gi: number, patch: { title?: string; description?: string }) {
    setLessonGoalProposal((prev) =>
      prev
        ? {
            ...prev,
            lessons: prev.lessons.map((l) =>
              l.lessonId === lessonId
                ? { ...l, goals: l.goals.map((g, i) => (i === gi ? { ...g, ...patch } : g)) }
                : l
            ),
          }
        : prev
    );
  }

  function removeLessonGoalProposal(lessonId: number, gi: number) {
    setLessonGoalProposal((prev) =>
      prev
        ? {
            ...prev,
            lessons: prev.lessons.map((l) =>
              l.lessonId === lessonId ? { ...l, goals: l.goals.filter((_, i) => i !== gi) } : l
            ),
          }
        : prev
    );
  }

  async function saveLessonGoalProposal(p: LessonGoalProposal) {
    setError(null);
    try {
      for (const l of p.lessons) {
        if (!l.goals.length) continue;
        const newIds: number[] = [];
        for (const g of l.goals) {
          const res = await api("/api/goals", "POST", {
            scope: "LES",
            moduleId: p.moduleId,
            trajectId: traject.id,
            title: g.title,
            description: g.description,
            bloomLevel: g.bloomLevel || null,
            parentGoalId: g.parentGoalId ?? null,
          });
          newIds.push(res.goal.id);
        }
        const les = modules.find((mm) => mm.id === p.moduleId)?.lessons.find((x) => x.id === l.lessonId);
        const existing = les ? les.goals.map((lg) => lg.learningGoalId) : [];
        await api(`/api/lessons/${l.lessonId}`, "PATCH", { goalIds: [...existing, ...newIds] });
      }
      setLessonGoalProposal(null);
      await reload();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function generateLessonPlan(
    lesson: Lesson,
    goalIds: number[]
  ): Promise<{
    title: string;
    introduction: string;
    activities: string;
    materials: string;
    assessment: string;
  } | null> {
    setBusy(`lesson-${lesson.id}`);
    setError(null);
    try {
      const data = await api("/api/ai/generate", "POST", {
        kind: "lesson-plan",
        lessonId: lesson.id,
        goalIds,
      });
      const { title, introduction, activities, materials, assessment } = data.plan;
      await updateLesson(lesson.id, { title, introduction, activities, assessment });
      return { title, introduction, activities, materials, assessment };
    } catch (err) {
      setError((err as Error).message);
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function generateAssignments(lesson: Lesson) {
    setBusy(`assignments-${lesson.id}`);
    setError(null);
    try {
      const data = await api("/api/ai/generate", "POST", { kind: "assignments", lessonId: lesson.id });
      for (const a of data.assignments) {
        await api("/api/assignments", "POST", { lessonId: lesson.id, ...a, aiGenerated: true });
      }
      await reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function deleteAssignment(lessonId: number, id: number) {
    await api(`/api/assignments?id=${id}`, "DELETE");
    await reload();
  }

  return (
    <div className="space-y-8">
      <div>
        <Link href="/trajecten" className="text-sm text-indigo-600 hover:underline">
          ← Alle lestrajecten
        </Link>
        <h1 className="text-2xl font-bold mt-2">{traject.title}</h1>
        <p className="text-slate-500">
          {traject.subject}
          {traject.cohort ? ` · ${traject.cohort}` : ""} · {fmt(traject.periodStart)} – {fmt(traject.periodEnd)} ·{" "}
          {traject.lessonsPerWeek} lessen/week · {traject.lessonDurationMin} min/les
          {traject.qualificationFile && ` · Dossier: ${traject.qualificationFile.title}`}
        </p>
        <p className="text-sm text-slate-600 mt-1">
          <strong>{modules.length}</strong> modules · <strong>{totalWeeks}</strong> weken ·{" "}
          <strong>{totalLessons}</strong> lessen
        </p>
      </div>

      {error && <p className="text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2">{error}</p>}

      <TrajectGoals
        trajectId={traject.id}
        kerntaken={traject.qualificationFile?.kerntaken || []}
        initialGoals={trajectGoals}
        onChange={(gs) => setTrajectGoals(gs.map((g) => ({ ...g, scope: "TRAJECT" })))}
      />

      {trajectGoals.length > 0 && (
        <section className="card p-6 space-y-3">
          <div>
            <h2 className="font-semibold text-lg">Dekkingscheck trajectdoelen</h2>
            <p className="text-sm text-slate-500">
              Per trajectdoel zie je aan hoeveel moduledoelen (en in hoeveel lessen) het gekoppeld is. Zo controleer
              je of elk trajectdoel ergens in een periode daadwerkelijk wordt behandeld.
            </p>
          </div>
          <ul className="space-y-2">
            {trajectGoals.map((tg) => {
              const childGoals = modules.flatMap((m) => m.goals.filter((g) => g.parentGoalId === tg.id));
              const lessonCount = modules
                .flatMap((m) => m.lessons)
                .filter((l) => l.goals.some((lg) => childGoals.some((cg) => cg.id === lg.learningGoalId))).length;
              return (
                <li
                  key={tg.id}
                  className="border border-slate-200 rounded-lg p-3 flex items-center justify-between gap-4"
                >
                  <span className="text-sm font-medium">{tg.title}</span>
                  {childGoals.length === 0 ? (
                    <span className="badge bg-red-50 text-red-700 whitespace-nowrap">
                      ⚠ niet gedekt in een periode
                    </span>
                  ) : (
                    <span className="badge bg-emerald-50 text-emerald-700 whitespace-nowrap">
                      {childGoals.length} moduledoel{childGoals.length === 1 ? "" : "en"} · {lessonCount}{" "}
                      les{lessonCount === 1 ? "" : "sen"}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {modules.map((m, mi) => (
        <section key={m.id} className="card p-6 space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div className="flex-1">
              <p className="text-xs font-semibold text-indigo-600 uppercase">Periode {mi + 1}</p>
              <h2 className="font-semibold text-lg">{m.title}</h2>
              {m.description && <p className="text-sm text-slate-500">{m.description}</p>}
              <p className="text-sm text-slate-600 mt-1">
                {m.weeks} weken · {m.lessons.length} lessen · {m.goals.length} leerdoelen
              </p>
            </div>
            <div className="flex flex-col gap-2 items-end">
              <div className="flex gap-2">
                <button
                  onClick={() => generateModuleGoals(m.id)}
                  className="btn-primary text-xs px-2 py-1"
                  disabled={busy === `module-${m.id}`}
                >
                  {busy === `module-${m.id}` ? "AI verdeelt..." : "✨ AI verdeel doelen over periode"}
                </button>
                <button
                  onClick={() => generateLessonGoals(m)}
                  className="btn-secondary text-xs px-2 py-1"
                  disabled={busy === `lesson-goals-${m.id}`}
                >
                  {busy === `lesson-goals-${m.id}` ? "AI verdeelt..." : "✨ AI lesdoelen per les"}
                </button>
                <button onClick={() => deleteModule(m.id)} className="btn-danger text-xs px-2 py-1">
                  Verwijder
                </button>
              </div>
              <div className="flex items-center gap-2">
                <label className="text-xs text-slate-500">Weken:</label>
                <input
                  type="number"
                  min={1}
                  max={52}
                  defaultValue={m.weeks}
                  onBlur={(e) => {
                    const v = Number(e.target.value);
                    if (v !== m.weeks && v >= 1) updateModule(m.id, { weeks: v });
                  }}
                  className="input w-20 px-2 py-1 text-sm"
                />
              </div>
            </div>
          </div>

          <details className="border border-slate-200 rounded-lg p-3">
            <summary className="text-sm font-medium cursor-pointer">
              AI-instellingen voor deze periode (doelen + context)
            </summary>
            <div className="mt-3 space-y-3">
              {trajectGoals.length > 0 ? (
                <div>
                  <p className="text-xs font-semibold text-slate-500 uppercase mb-1">
                    Trajectdoelen die in deze periode aan bod komen
                  </p>
                  <div className="grid md:grid-cols-2 gap-1 max-h-40 overflow-y-auto border border-slate-200 rounded-lg p-2">
                    {trajectGoals.map((tg) => {
                      const sel = moduleGoalSel[m.id] ?? null;
                      const checked = sel === null ? true : sel.includes(tg.id);
                      return (
                        <label key={tg.id} className="flex items-start gap-2 text-xs">
                          <input
                            type="checkbox"
                            className="mt-0.5"
                            checked={checked}
                            onChange={() => toggleModuleGoal(m.id, tg.id)}
                          />
                          <span>{tg.title}</span>
                        </label>
                      );
                    })}
                  </div>
                  <p className="text-xs text-slate-400 mt-1">
                    Alles aangevinkt = alle trajectdoelen mogen in deze periode aan bod komen. Vink uit wat hier
                    niet thuishoort.
                  </p>
                </div>
              ) : (
                <p className="text-xs text-amber-700 bg-amber-50 rounded-lg px-3 py-2">
                  Genereer eerst trajectbrede leerdoelen bovenaan, dan kun je hier per periode selecteren welke
                  daarvan aan bod komen.
                </p>
              )}
              <div>
                <label className="label">Extra context voor de AI (optioneel)</label>
                <input
                  className="input"
                  placeholder="bijv. deze periode is praktisch gericht; theorie van latere periodes nog niet gebruiken"
                  value={moduleContext[m.id] || ""}
                  onChange={(e) => setModuleContext({ ...moduleContext, [m.id]: e.target.value })}
                />
              </div>
            </div>
          </details>

          {m.goals.length > 0 && (
            <details className="border border-slate-200 rounded-lg p-3">
              <summary className="text-sm font-medium cursor-pointer">Leerdoelen ({m.goals.length})</summary>
              <ul className="mt-2 space-y-2">
                {m.goals.map((g) => (
                  <li key={g.id} className="text-sm text-slate-600 flex gap-2 items-start justify-between">
                    <span className="flex gap-2">
                      <span className="text-indigo-500">◆</span>
                      <span>
                        <span className="font-medium">{g.title}</span>
                        {g.bloomLevel && (
                          <span className="badge bg-violet-50 text-violet-700 ml-1">{g.bloomLevel}</span>
                        )}
                        {g.parentGoal && (
                          <span className="badge bg-indigo-50 text-indigo-700 ml-1">→ {g.parentGoal.title}</span>
                        )}
                        <span className="text-slate-500"> — {g.description}</span>
                      </span>
                    </span>
                    <select
                      className="input text-xs px-1 py-0.5 w-52 shrink-0"
                      value={g.parentGoalId ?? ""}
                      onChange={(e) => linkModuleGoal(g.id, e.target.value)}
                      title="Koppel dit moduledoel aan een trajectdoel"
                    >
                      <option value="">geen koppeling</option>
                      {trajectGoals.map((tg) => (
                        <option key={tg.id} value={tg.id}>
                          {tg.title}
                        </option>
                      ))}
                    </select>
                  </li>
                ))}
              </ul>
            </details>
          )}

          <ModuleAssignmentPanel
            module={m}
            proposal={finalProposal?.moduleId === m.id ? finalProposal : null}
            busy={busy}
            onUpdate={(patch) => updateModule(m.id, patch)}
            onGenerate={() => generateFinalAssignment(m)}
            onEditProposal={(patch) => finalProposal && setFinalProposal({ ...finalProposal, ...patch })}
            onSaveProposal={saveFinalProposal}
            onDismissProposal={() => setFinalProposal(null)}
            onDeleteAssignment={deleteAnyAssignment}
            onAddManual={() =>
              setFinalProposal({ moduleId: m.id, title: "", description: "", criteria: "", fromAi: false })
            }
          />

          {lessonGoalProposal?.moduleId === m.id && (
            <LessonGoalProposalPanel
              proposal={lessonGoalProposal}
              onEdit={editLessonGoalProposal}
              onRemove={removeLessonGoalProposal}
              onSave={() => saveLessonGoalProposal(lessonGoalProposal)}
              onDismiss={() => setLessonGoalProposal(null)}
            />
          )}

          <div className="space-y-3">
            {m.lessons.map((lesson) => (
              <LessonCard
                key={lesson.id}
                lesson={lesson}
                moduleGoals={m.goals}
                otherGoals={[...trajectGoalList, ...generalGoals]}
                goalUsage={goalUsage}
                busy={busy}
                onSave={updateLesson}
                onGeneratePlan={generateLessonPlan}
                onGenerateAssignments={generateAssignments}
                onDeleteAssignment={deleteAssignment}
              />
            ))}
          </div>
        </section>
      ))}

      <form onSubmit={addModule} className="card p-6">
        <h2 className="font-semibold text-lg mb-4">Nieuwe module/periode toevoegen</h2>
        <div className="grid md:grid-cols-3 gap-3 items-end">
          <div>
            <label className="label">Titel</label>
            <input
              className="input"
              placeholder="bijv. Periode 1: Linux basis"
              value={newModule.title}
              onChange={(e) => setNewModule({ ...newModule, title: e.target.value })}
            />
          </div>
          <div>
            <label className="label">Aantal weken</label>
            <input
              type="number"
              min={1}
              max={52}
              className="input"
              value={newModule.weeks}
              onChange={(e) => setNewModule({ ...newModule, weeks: e.target.value })}
            />
          </div>
          <div>
            <label className="label">Omschrijving (optioneel)</label>
            <input
              className="input"
              value={newModule.description}
              onChange={(e) => setNewModule({ ...newModule, description: e.target.value })}
            />
          </div>
        </div>
        <button type="submit" className="btn-primary mt-4">
          Module toevoegen
        </button>
        <p className="text-xs text-slate-400 mt-2">
          Lessen worden automatisch aangemaakt (weken × {traject.lessonsPerWeek} lessen/week) en over de periode
          ingepland vanaf de startdatum.
        </p>
      </form>
    </div>
  );
}

function ModuleAssignmentPanel({
  module,
  proposal,
  busy,
  onUpdate,
  onGenerate,
  onEditProposal,
  onSaveProposal,
  onDismissProposal,
  onDeleteAssignment,
  onAddManual,
}: {
  module: Module;
  proposal: FinalProposal | null;
  busy: string | null;
  onUpdate: (patch: Record<string, unknown>) => Promise<void>;
  onGenerate: () => void;
  onEditProposal: (patch: Partial<FinalProposal>) => void;
  onSaveProposal: (p: FinalProposal) => Promise<void>;
  onDismissProposal: () => void;
  onDeleteAssignment: (id: number) => Promise<void>;
  onAddManual: () => void;
}) {
  const isFinal = module.assignmentMode === "final";
  const finals = module.assignments.filter((a) => a.type === "eindopdracht");
  return (
    <div className="border border-slate-200 rounded-lg p-3 space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-xs font-medium text-slate-500">Opdrachten:</span>
        <select
          className="input text-xs px-2 py-1 w-80"
          value={module.assignmentMode}
          onChange={(e) => onUpdate({ assignmentMode: e.target.value })}
        >
          <option value="perLesson">Losse lesopdrachten per les</option>
          <option value="final">Doorlopende eindopdracht — oplevering aan einde periode</option>
        </select>
        {isFinal && (
          <>
            <button
              onClick={onGenerate}
              className="btn-secondary text-xs px-2 py-1"
              disabled={busy === `final-${module.id}`}
            >
              {busy === `final-${module.id}` ? "AI genereert..." : "✨ AI eindopdracht voorstellen"}
            </button>
            <button onClick={onAddManual} className="btn-secondary text-xs px-2 py-1">
              + Eindopdracht handmatig
            </button>
          </>
        )}
      </div>
      {isFinal && (
        <div className="space-y-2">
          {finals.length === 0 && !proposal && (
            <p className="text-xs text-slate-400">Nog geen eindopdracht voor deze periode.</p>
          )}
          {finals.length > 0 && (
            <ul className="space-y-2">
              {finals.map((a) => (
                <li
                  key={a.id}
                  className="border border-amber-200 bg-amber-50/60 rounded-lg p-3 flex justify-between gap-4"
                >
                  <div>
                    <p className="text-sm font-medium">
                      {a.title}
                      <span className="badge bg-amber-100 text-amber-800 ml-1">eindopdracht</span>
                      {a.aiGenerated && <span className="badge bg-emerald-50 text-emerald-700 ml-1">AI</span>}
                    </p>
                    <p className="text-sm text-slate-600 whitespace-pre-line">{a.description}</p>
                  </div>
                  <button onClick={() => onDeleteAssignment(a.id)} className="btn-danger text-xs px-2 py-1 h-fit">
                    Verwijder
                  </button>
                </li>
              ))}
            </ul>
          )}
          {proposal && (
            <div className="border border-indigo-200 bg-indigo-50/50 rounded-lg p-3 space-y-2">
              <input
                className="input"
                value={proposal.title}
                onChange={(e) => onEditProposal({ title: e.target.value })}
                placeholder="Titel eindopdracht"
              />
              <textarea
                className="input min-h-20"
                value={proposal.description}
                onChange={(e) => onEditProposal({ description: e.target.value })}
                placeholder="Beschrijving: eindproduct, oplevervorm en -moment"
              />
              <textarea
                className="input min-h-16"
                value={proposal.criteria}
                onChange={(e) => onEditProposal({ criteria: e.target.value })}
                placeholder="Beoordelingscriteria (gekoppeld aan de leerdoelen)"
              />
              <div className="flex gap-2">
                <button onClick={() => onSaveProposal(proposal)} className="btn-primary text-xs px-2 py-1">
                  Eindopdracht opslaan
                </button>
                <button onClick={onDismissProposal} className="btn-danger text-xs px-2 py-1">
                  ✕
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function LessonGoalProposalPanel({
  proposal,
  onEdit,
  onRemove,
  onSave,
  onDismiss,
}: {
  proposal: LessonGoalProposal;
  onEdit: (lessonId: number, gi: number, patch: { title?: string; description?: string }) => void;
  onRemove: (lessonId: number, gi: number) => void;
  onSave: () => void;
  onDismiss: () => void;
}) {
  return (
    <div className="border border-indigo-200 bg-indigo-50/40 rounded-lg p-4 space-y-3">
      <p className="text-sm font-medium">
        AI-voorstel lesdoelen per les — bewerk naar inzicht; bij opslaan worden ze als lesdoelen aangemaakt en
        automatisch aan de les gekoppeld:
      </p>
      {proposal.lessons.map((l) => (
        <div key={l.lessonId} className="border border-slate-200 rounded-lg p-3 space-y-2 bg-white">
          <p className="text-xs font-semibold text-slate-500">
            Les {l.lessonNumber}
            {l.lessonTitle ? `: ${l.lessonTitle}` : ""} — {l.goals.length} lesdoel{l.goals.length === 1 ? "" : "en"}
          </p>
          {l.goals.length === 0 && <p className="text-xs text-slate-400">Geen lesdoelen voorgesteld voor deze les.</p>}
          {l.goals.map((g, gi) => (
            <div key={gi} className="flex gap-2 items-start">
              <div className="flex-1 space-y-1">
                <input
                  className="input text-sm"
                  value={g.title}
                  onChange={(e) => onEdit(l.lessonId, gi, { title: e.target.value })}
                  placeholder="Titel lesdoel"
                />
                <textarea
                  className="input text-sm min-h-12"
                  value={g.description}
                  onChange={(e) => onEdit(l.lessonId, gi, { description: e.target.value })}
                  placeholder="Beschrijving / leeruitkomst"
                />
              </div>
              <button onClick={() => onRemove(l.lessonId, gi)} className="btn-danger text-xs px-2 py-1 h-fit">
                ✕
              </button>
            </div>
          ))}
        </div>
      ))}
      <div className="flex gap-2">
        <button onClick={onSave} className="btn-primary text-xs px-2 py-1">
          Alle lesdoelen opslaan
        </button>
        <button onClick={onDismiss} className="btn-danger text-xs px-2 py-1">
          ✕ weggooien
        </button>
      </div>
    </div>
  );
}

function LessonCard({
  lesson,
  moduleGoals,
  otherGoals,
  goalUsage,
  busy,
  onSave,
  onGeneratePlan,
  onGenerateAssignments,
  onDeleteAssignment,
}: {
  lesson: Lesson;
  moduleGoals: Goal[];
  otherGoals: (Goal & { scope: string })[];
  goalUsage: Record<number, { lessonId: number; lessonNumber: number }[]>;
  busy: string | null;
  onSave: (id: number, patch: Record<string, unknown>) => Promise<void>;
  onGeneratePlan: (
    lesson: Lesson,
    goalIds: number[]
  ) => Promise<{
    title: string;
    introduction: string;
    activities: string;
    materials: string;
    assessment: string;
  } | null>;
  onGenerateAssignments: (lesson: Lesson) => Promise<void>;
  onDeleteAssignment: (lessonId: number, id: number) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(lesson.title);
  const [date, setDate] = useState(lesson.date ? lesson.date.slice(0, 10) : "");
  const [introduction, setIntroduction] = useState(lesson.introduction || "");
  const [activities, setActivities] = useState(lesson.activities || "");
  const [materials, setMaterials] = useState(lesson.materials || "");
  const [assessment, setAssessment] = useState(lesson.assessment || "");
  const [selectedGoals, setSelectedGoals] = useState<number[]>(lesson.goals.map((g) => g.learningGoalId));
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setTitle(lesson.title);
    setDate(lesson.date ? lesson.date.slice(0, 10) : "");
    setIntroduction(lesson.introduction || "");
    setActivities(lesson.activities || "");
    setMaterials(lesson.materials || "");
    setAssessment(lesson.assessment || "");
    setSelectedGoals(lesson.goals.map((g) => g.learningGoalId));
  }, [lesson]);

  function toggleGoal(id: number) {
    setSelectedGoals((prev) => (prev.includes(id) ? prev.filter((g) => g !== id) : [...prev, id]));
  }

  function goalCheckbox(g: Goal, label: string) {
    const usedElsewhere = (goalUsage[g.id] || []).filter((u) => u.lessonId !== lesson.id);
    return (
      <label key={g.id} className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="mt-1"
          checked={selectedGoals.includes(g.id)}
          onChange={() => toggleGoal(g.id)}
        />
        <span>
          {g.title}
          <span className="badge bg-slate-100 text-slate-500 ml-1">{label}</span>
          {usedElsewhere.length > 0 && (
            <span className="badge bg-amber-50 text-amber-700 ml-1">
              al in les {usedElsewhere.map((u) => u.lessonNumber).join(", ")}
            </span>
          )}
        </span>
      </label>
    );
  }

  async function save() {
    setSaving(true);
    await onSave(lesson.id, {
      title,
      date: date || null,
      introduction,
      activities,
      materials,
      assessment,
      goalIds: selectedGoals,
    });
    setSaving(false);
  }

  return (
    <div className="border border-slate-200 rounded-lg">
      <button
        className="w-full flex items-center justify-between p-3 text-left"
        onClick={() => setOpen(!open)}
      >
        <div>
          <p className="font-medium text-sm">
            Les {lesson.number} ({lesson.numberInModule} in periode): {lesson.title}
            {lesson.aiGenerated && <span className="badge bg-emerald-50 text-emerald-700 ml-2">AI</span>}
          </p>
          <p className="text-xs text-slate-400">
            Week {lesson.week} · {fmt(lesson.date)} · {lesson.durationMin} min · {lesson.goals.length} leerdoelen ·{" "}
            {lesson.assignments.length} opdrachten
          </p>
        </div>
        <span className="text-slate-400">{open ? "▾" : "▸"}</span>
      </button>
      {open && (
        <div className="border-t border-slate-100 p-4 space-y-4">
          <div className="grid md:grid-cols-2 gap-3">
            <div>
              <label className="label">Titel</label>
              <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
            </div>
            <div>
              <label className="label">Datum</label>
              <input type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
          </div>

          <div>
            <p className="label">Gekoppelde leerdoelen</p>
            <div className="max-h-64 overflow-y-auto border border-slate-200 rounded-lg p-3 space-y-3">
              {moduleGoals.length === 0 && otherGoals.length === 0 && (
                <p className="text-sm text-slate-400">Geen leerdoelen beschikbaar.</p>
              )}
              {moduleGoals.length > 0 && (
                <div>
                  <p className="text-xs font-semibold text-indigo-600 uppercase mb-1">Doelen van deze periode</p>
                  <div className="grid md:grid-cols-2 gap-1">
                    {moduleGoals.map((g) => goalCheckbox(g, "periode"))}
                  </div>
                </div>
              )}
              {otherGoals.filter((g) => g.scope === "TRAJECT").length > 0 && (
                <div>
                  <p className="text-xs font-semibold text-slate-500 uppercase mb-1">Trajectdoelen</p>
                  <div className="grid md:grid-cols-2 gap-1">
                    {otherGoals.filter((g) => g.scope === "TRAJECT").map((g) => goalCheckbox(g, "traject"))}
                  </div>
                </div>
              )}
              {otherGoals.filter((g) => g.scope === "GENERAL").length > 0 && (
                <div>
                  <p className="text-xs font-semibold text-slate-500 uppercase mb-1">Algemene doelen (dossier)</p>
                  <div className="grid md:grid-cols-2 gap-1">
                    {otherGoals.filter((g) => g.scope === "GENERAL").map((g) => goalCheckbox(g, "algemeen"))}
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="grid md:grid-cols-2 gap-3">
            <div>
              <label className="label">Inleiding</label>
              <textarea className="input min-h-24" value={introduction} onChange={(e) => setIntroduction(e.target.value)} />
            </div>
            <div>
              <label className="label">Activiteiten</label>
              <textarea className="input min-h-24" value={activities} onChange={(e) => setActivities(e.target.value)} />
            </div>
            <div>
              <label className="label">Materialen</label>
              <textarea className="input min-h-16" value={materials} onChange={(e) => setMaterials(e.target.value)} />
            </div>
            <div>
              <label className="label">Beoordeling / afsluiting</label>
              <textarea className="input min-h-16" value={assessment} onChange={(e) => setAssessment(e.target.value)} />
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <button onClick={save} className="btn-primary" disabled={saving}>
              {saving ? "Opslaan..." : "Les opslaan"}
            </button>
            <button
              onClick={async () => {
                const plan = await onGeneratePlan(lesson, selectedGoals);
                if (plan) {
                  setTitle(plan.title ?? "");
                  setIntroduction(plan.introduction ?? "");
                  setActivities(plan.activities ?? "");
                  setMaterials(plan.materials ?? "");
                  setAssessment(plan.assessment ?? "");
                }
              }}
              className="btn-secondary"
              disabled={busy === `lesson-${lesson.id}`}
            >
              {busy === `lesson-${lesson.id}` ? "AI genereert..." : "✨ AI lesplan"}
            </button>
            <button
              onClick={() => onGenerateAssignments(lesson)}
              className="btn-secondary"
              disabled={busy === `assignments-${lesson.id}`}
            >
              {busy === `assignments-${lesson.id}` ? "AI genereert..." : "✨ AI opdrachten"}
            </button>
            <a href={`/api/lessons/${lesson.id}/pptx`} className="btn-secondary">
              ⬇ PowerPoint
            </a>
          </div>

          {lesson.assignments.length > 0 && (
            <div>
              <p className="label">Opdrachten</p>
              <ul className="space-y-2">
                {lesson.assignments.map((a) => (
                  <li key={a.id} className="border border-slate-200 rounded-lg p-3 flex justify-between gap-4">
                    <div>
                      <p className="text-sm font-medium">
                        {a.title}
                        <span className="badge bg-slate-100 text-slate-600 ml-2">{a.type}</span>
                      </p>
                      <p className="text-sm text-slate-600">{a.description}</p>
                    </div>
                    <button
                      onClick={() => onDeleteAssignment(lesson.id, a.id)}
                      className="btn-danger text-xs px-2 py-1 h-fit"
                    >
                      Verwijder
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
