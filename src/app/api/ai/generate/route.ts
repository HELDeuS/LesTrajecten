import { NextRequest, NextResponse } from "next/server";
import { withAuth } from "@/lib/api";
import { db } from "@/lib/db";
import { AiError, logGeneration, aiJson } from "@/lib/ai";

type GoalItem = { title: string; description: string; bloomLevel?: string; parentGoalIndex?: number | null };

const NL_SYSTEM =
  "Je bent een expert in het Nederlands mbo-onderwijs en curriculumontwerp. " +
  "Je werkt volgens de richtlijnen van kwalificatiedossiers (KBB/SBB), Bloom-taxonomie en constructief alignment. " +
  "Je antwoordt altijd in het Nederlands en alleen met geldige JSON in het gevraagde formaat. " +
  "Alle velden in je JSON-antwoord zijn platte strings; lijsten geef je als \u00e9\u00e9n string met enters en ' - ' (nooit arrays of geneste objecten als veldwaarde).";

function asText(v: unknown): string {
  if (typeof v === "string") return v;
  if (v == null) return "";
  if (Array.isArray(v)) {
    return v
      .map((item) => {
        if (typeof item === "string") return `- ${item}`;
        if (item && typeof item === "object") {
          return `- ${Object.entries(item as Record<string, unknown>)
            .map(([k, val]) => `${k}: ${typeof val === "object" ? JSON.stringify(val) : String(val)}`)
            .join(" | ")}`;
        }
        return `- ${String(item)}`;
      })
      .join("\n");
  }
  if (typeof v === "object") return JSON.stringify(v, null, 2);
  return String(v);
}

export async function POST(req: NextRequest) {
  return withAuth(req, async ({ user }) => {
    const body = await req.json();
    const { kind } = body;

    try {
      if (kind === "general-goals") {
        return await generateGeneralGoals(user.id, body);
      }
      if (kind === "analyze-dossier") {
        return await analyzeDossier(user.id, body);
      }
      if (kind === "traject-goals") {
        return await generateTrajectGoals(user.id, body);
      }
      if (kind === "module-goals") {
        return await generateModuleGoals(user.id, body);
      }
      if (kind === "lesson-plan") {
        return await generateLessonPlan(user.id, body);
      }
      if (kind === "assignments") {
        return await generateAssignments(user.id, body);
      }
      if (kind === "final-assignment") {
        return await generateFinalAssignment(user.id, body);
      }
      if (kind === "lesson-goals") {
        return await generateLessonGoals(user.id, body);
      }
      return NextResponse.json({ error: "Onbekend generatietype." }, { status: 400 });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // Log ook mislukte aanroepen, zodat het AI-log in Beheer laat zien of de
      // provider correct wordt aangesproken.
      await logGeneration(user.id, `error:${body.kind || "onbekend"}`, JSON.stringify(body).slice(0, 2000), `ERROR: ${msg}`).catch(() => undefined);
      if (e instanceof AiError) {
        return NextResponse.json({ error: e.message }, { status: e.status });
      }
      throw e;
    }
  });
}

async function generateGeneralGoals(userId: number, body: { dossierId: number; context?: string }) {
  const dossier = await db.qualificationFile.findUnique({ where: { id: Number(body.dossierId) } });
  if (!dossier) throw new AiError("Kwalificatiedossier niet gevonden.", 404);
  const input = `Kwalificatiedossier: ${dossier.title}\n\n${dossier.content}\n\nExtra context: ${body.context || "geen"}`;
  const result = await aiJson<{ goals: GoalItem[] }>(
    NL_SYSTEM,
    `Analyseer het onderstaande kwalificatiedossier en stel algemene leerdoelen en leeruitkomsten op op niveau 2 (kerndoelen/vakdoelen). Gebruik Bloom-taxonomie voor het niveau. Maximaal 12 doelen.\n\n${input}\n\n` +
      `Antwoord als JSON: {"goals": [{"title": "...", "description": "...", "bloomLevel": "..."}]}`
  );
  await logGeneration(userId, "general-goals", input, JSON.stringify(result));
  const goals = (result.goals ?? []).map((g) => ({
    ...g,
    title: asText(g.title),
    description: asText(g.description),
    bloomLevel: asText(g.bloomLevel ?? ""),
  }));
  return NextResponse.json({ goals });
}

async function analyzeDossier(userId: number, body: { dossierId: number }) {
  const dossier = await db.qualificationFile.findUnique({
    where: { id: Number(body.dossierId) },
    include: { kerntaken: { include: { werkprocessen: true } } },
  });
  if (!dossier) throw new AiError("Kwalificatiedossier niet gevonden.", 404);
  const input = `Kwalificatiedossier: ${dossier.title}

${dossier.content}`;
  const result = await aiJson<{
    kerntaken: { code: string; title: string; description?: string; werkprocessen: { code: string; title: string; description?: string }[] }[];
  }>(
    NL_SYSTEM,
    `Analyseer het onderstaande kwalificatiedossier en extraheer alle kerntaken met bijbehorende werkprocessen. Gebruik de officiële codes en formuleringen uit het dossier (bijv. kerntaak KT1 met werkprocessen 1.1, 1.2). Voeg geen kerntaken of werkprocessen toe die niet in het dossier staan.

${input}

` +
      `Antwoord als JSON: {"kerntaken": [{"code": "...", "title": "...", "description": "...", "werkprocessen": [{"code": "...", "title": "...", "description": "..."}]}]}`
  );
  await db.kerntaak.deleteMany({ where: { qualificationFileId: dossier.id } });
  const saved = [];
  for (const [ki, kt] of (result.kerntaken ?? []).entries()) {
    const kerntaak = await db.kerntaak.create({
      data: {
        qualificationFileId: dossier.id,
        code: kt.code || `KT${ki + 1}`,
        title: kt.title,
        description: kt.description || null,
        order: ki,
      },
    });
    const wps = [];
    for (const [wi, wp] of (kt.werkprocessen ?? []).entries()) {
      wps.push(
        await db.werkproces.create({
          data: {
            kerntaakId: kerntaak.id,
            code: wp.code || `${ki + 1}.${wi + 1}`,
            title: wp.title,
            description: wp.description || null,
            order: wi,
          },
        })
      );
    }
    saved.push({ ...kerntaak, werkprocessen: wps });
  }
  await logGeneration(userId, "analyze-dossier", input, JSON.stringify(result));
  return NextResponse.json({ kerntaken: saved });
}

async function generateTrajectGoals(
  userId: number,
  body: { trajectId: number; werkprocesIds: number[]; context?: string }
) {
  const traject = await db.traject.findUnique({
    where: { id: Number(body.trajectId) },
    include: {
      qualificationFile: true,
      modules: { orderBy: { order: "asc" } },
    },
  });
  if (!traject) throw new AiError("Traject niet gevonden.", 404);
  const werkprocessen = await db.werkproces.findMany({
    where: { id: { in: (body.werkprocesIds || []).map(Number) } },
    include: { kerntaak: true },
  });
  if (!werkprocessen.length) {
    throw new AiError("Selecteer eerst minimaal één werkproces.", 400);
  }
  const wpText = werkprocessen
    .map((wp) => `- [${wp.kerntaak.code}] ${wp.kerntaak.title} — werkproces ${wp.code}: ${wp.title}${wp.description ? ` (${wp.description})` : ""}`)
    .join("\n");
  const moduleText = traject.modules
    .map((m, i) => `- Periode ${i + 1}: ${m.title} (${m.weeks} weken)`)
    .join("\n");
  const input = `Vak/traject: ${traject.title} (${traject.subject})
Kwalificatiedossier: ${traject.qualificationFile?.title || "geen"}
Gekozen kerntaken en werkprocessen:
${wpText}
Periodes:
${moduleText || "nog geen periodes"}
Extra context: ${body.context || "geen"}`;
  const result = await aiJson<{ goals: GoalItem[] }>(
    NL_SYSTEM,
    `Op basis van de gekozen kerntaken en werkprocessen stel je leerdoelen en leeruitkomsten op voor het COMPLETE traject (niet per periode). Dek alle gekozen werkprocessen af. Formuleer ze toetsbaar en concreet op mbo-niveau, met Bloom-niveau. Maximaal 15 doelen.

${input}

` +
      `Antwoord als JSON: {"goals": [{"title": "...", "description": "...", "bloomLevel": "..."}]}`
  );
  await logGeneration(userId, "traject-goals", input, JSON.stringify(result));
  const goals = (result.goals ?? []).map((g) => ({
    ...g,
    title: asText(g.title),
    description: asText(g.description),
    bloomLevel: asText(g.bloomLevel ?? ""),
  }));
  return NextResponse.json({ goals });
}

async function generateModuleGoals(
  userId: number,
  body: { moduleId: number; subject: string; context?: string; goalIds?: number[] }
) {
  const module = await db.module.findUnique({
    where: { id: Number(body.moduleId) },
    include: {
      traject: {
        include: {
          goals: { where: { scope: "TRAJECT" }, orderBy: { order: "asc" } },
          qualificationFile: { include: { goals: { where: { scope: "GENERAL" } } } },
          modules: { orderBy: { order: "asc" } },
        },
      },
    },
  });
  if (!module) throw new AiError("Module niet gevonden.", 404);
  const trajectGoals = module.traject.goals;
  const generalGoals = module.traject.qualificationFile?.goals ?? [];
  let sourceGoals = trajectGoals.length ? trajectGoals : generalGoals;
  if (body.goalIds?.length) {
    const selected = new Set(body.goalIds.map(Number));
    sourceGoals = sourceGoals.filter((g) => selected.has(g.id));
  }
  if (!sourceGoals.length) {
    throw new AiError(
      body.goalIds?.length
        ? "Geen van de geselecteerde doelen is beschikbaar voor deze periode. Pas de selectie aan."
        : "Er zijn nog geen trajectbrede leerdoelen. Genereer eerst leerdoelen voor het traject (of algemene doelen bij het dossier).",
      400
    );
  }
  const moduleIndex = module.traject.modules.findIndex((m) => m.id === module.id);
  const goalText = sourceGoals
    .map((g, i) => `- [${i}] ${g.title}: ${g.description}${g.bloomLevel ? ` (Bloom: ${g.bloomLevel})` : ""}`)
    .join("\n");
  const input = `Vak: ${module.traject.subject}\nModule/periode ${moduleIndex + 1} van ${module.traject.modules.length}: ${module.title} (${module.weeks} weken)\n${module.description || ""}\nTrajectbrede leerdoelen:\n${goalText}\nExtra context: ${body.context || "geen"}`;
  const result = await aiJson<{ goals: GoalItem[] }>(
    NL_SYSTEM,
    `Verdeel de onderstaande trajectbrede leerdoelen over deze periode van het traject. Kies de doelen die logisch in deze periode thuishoren (rekening houdend met de positie van de periode in het traject), en werk ze uit naar concrete, toetsbare leerdoelen en leeruitkomsten voor deze periode. Bepaal zelf een passende complexiteit: beginperiodes starten met lagere Bloom-niveaus (kennen/begrijpen/toepassen), latere periodes werken toe op hogere niveaus (analyseren/evalueren/creëren) en integratie van eerdere periodes. Maximaal 10 doelen. Geef per periode-doel ook "parentGoalIndex" mee: het nummer (0-based, zoals in [n] in bovenstaande lijst) van het trajectbrede leerdoel dat dit doel uitwerkt; gebruik null als het niet direct aan één trajectdoel hangt.\n\n${input}\n\n` +
      `Antwoord als JSON: {"goals": [{"title": "...", "description": "...", "bloomLevel": "...", "parentGoalIndex": 0}]}`
  );
  await logGeneration(userId, "module-goals", input, JSON.stringify(result));
  const goals = (result.goals ?? []).map((g) => ({
    ...g,
    title: asText(g.title),
    description: asText(g.description),
    bloomLevel: asText(g.bloomLevel ?? ""),
  }));
  return NextResponse.json({ goals });
}

async function generateLessonPlan(
  userId: number,
  body: { lessonId: number; goalIds?: number[]; context?: string }
) {
  const lesson = await db.lesson.findUnique({
    where: { id: Number(body.lessonId) },
    include: {
      traject: true,
      module: { include: { _count: { select: { lessons: true } } } },
      goals: { include: { learningGoal: true } },
    },
  });
  if (!lesson) throw new AiError("Les niet gevonden.", 404);
  const goalIds = body.goalIds?.length
    ? body.goalIds
    : lesson.goals.map((lg) => lg.learningGoalId);
  const goals = await db.learningGoal.findMany({ where: { id: { in: goalIds } } });
  const goalText =
    goals.map((g) => `- ${g.title}: ${g.description}${g.bloomLevel ? ` (Bloom: ${g.bloomLevel})` : ""}`).join("\n") ||
    "Geen leerdoelen gekoppeld.";
  const input = `Traject: ${lesson.traject.title} (vak: ${lesson.traject.subject})\nLes ${lesson.numberInModule} van ${lesson.module._count.lessons} in module "${lesson.module.title}", week ${lesson.week} van het traject, duur ${lesson.durationMin} minuten\nLeerdoelen:\n${goalText}\nExtra context: ${body.context || "geen"}`;
  const result = await aiJson<{
    title: string;
    introduction: string;
    activities: string;
    materials: string;
    assessment: string;
  }>(
    NL_SYSTEM,
    `Ontwerp een concreet lesplan voor de onderstaande les met een didactische structuur (bijv. directe instructie, verwerkingsfase, afsluiting). Houd rekening met de lesduur. Geef per fase tijdsindicaties.\n\n${input}\n\n` +
      `Antwoord als JSON: {"title": "...", "introduction": "...", "activities": "...", "materials": "...", "assessment": "..."}`
  );
  await logGeneration(userId, "lesson-plan", input, JSON.stringify(result));
  const plan = {
    title: asText(result.title),
    introduction: asText(result.introduction),
    activities: asText(result.activities),
    materials: asText(result.materials),
    assessment: asText(result.assessment),
  };
  return NextResponse.json({ plan });
}

async function generateLessonGoals(userId: number, body: { moduleId: number; context?: string }) {
  const module = await db.module.findUnique({
    where: { id: Number(body.moduleId) },
    include: {
      traject: true,
      goals: { orderBy: { order: "asc" }, include: { parentGoal: true } },
      lessons: { orderBy: { numberInModule: "asc" } },
    },
  });
  if (!module) throw new AiError("Module niet gevonden.", 404);
  if (!module.goals.length) {
    throw new AiError("Maak eerst moduledoelen voor deze periode (via 'AI verdeel doelen over periode').", 400);
  }
  const moduleGoalText = module.goals
    .map((g, i) => `- [${i}] id=${g.id} ${g.title}: ${g.description}${g.parentGoal ? ` (trajectdoel: ${g.parentGoal.title})` : ""}`)
    .join("\n");
  const lessonText = module.lessons
    .map((l) => `- les ${l.numberInModule} (id=${l.id}, week ${l.week}): ${l.title}`)
    .join("\n");
  const input = `Vak: ${module.traject.subject}\nPeriode: ${module.title} (${module.weeks} weken)\n${module.description || ""}\nModuledoelen:\n${moduleGoalText}\nLessen:\n${lessonText}\nExtra context: ${body.context || "geen"}`;
  const result = await aiJson<{
    lessons: {
      lessonId: number;
      goals: { title: string; description: string; bloomLevel?: string; parentGoalId?: number }[];
    }[];
  }>(
    NL_SYSTEM,
    `Verdeel de moduledoelen van deze periode over de individuele lessen: genereer per les 1-3 concrete, toetsbare lesdoelen die samen de moduledoelen dekken. Gebruik per lesdoel "parentGoalId" met het id van het moduledoel dat het uitwerkt (zie id=... in bovenstaande lijst). Bouw op in complexiteit: lagere Bloom-niveaus aan het begin van de periode, hogere niveaus later. Gebruik ALLEEN bestaande lessonId's uit bovenstaande lijst.\n\n${input}\n\n` +
      `Antwoord als JSON: {"lessons": [{"lessonId": 0, "goals": [{"title": "...", "description": "...", "bloomLevel": "...", "parentGoalId": 0}]}]}`
  );
  await logGeneration(userId, "lesson-goals", input, JSON.stringify(result));
  const lessons = (result.lessons ?? []).map((l) => ({
    lessonId: l.lessonId,
    goals: (l.goals ?? []).map((g) => ({
      ...g,
      title: asText(g.title),
      description: asText(g.description),
      bloomLevel: asText(g.bloomLevel ?? ""),
    })),
  }));
  return NextResponse.json({ lessons });
}

async function generateFinalAssignment(userId: number, body: { moduleId: number; context?: string }) {
  const module = await db.module.findUnique({
    where: { id: Number(body.moduleId) },
    include: {
      traject: { include: { goals: { where: { scope: "TRAJECT" }, orderBy: { order: "asc" } } } },
      goals: { orderBy: { order: "asc" }, include: { parentGoal: true } },
      lessons: { orderBy: { numberInModule: "asc" }, select: { title: true } },
    },
  });
  if (!module) throw new AiError("Module niet gevonden.", 404);
  const goalText =
    module.goals
      .map((g) => `- ${g.title}: ${g.description}${g.parentGoal ? ` (trajectdoel: ${g.parentGoal.title})` : ""}`)
      .join("\n") || "geen moduledoelen";
  const trajectGoalText =
    module.traject.goals.map((g) => `- ${g.title}: ${g.description}`).join("\n") || "geen trajectdoelen";
  const input = `Vak: ${module.traject.subject}\nPeriode: ${module.title} (${module.weeks} weken)\nBeschrijving periode: ${module.description || "geen"}\nModuledoelen:\n${goalText}\nTrajectdoelen:\n${trajectGoalText}\nLessen in deze periode: ${module.lessons.map((l) => l.title).join("; ") || "geen"}\nExtra context: ${body.context || "geen"}`;
  const result = await aiJson<{ title: string; description: string; criteria: string }>(
    NL_SYSTEM,
    `Ontwerp \u00e9\u00e9n doorlopende eindopdracht voor deze periode, opgeleverd aan het einde van de periode. Baseer de opdracht strikt op bovenstaande moduledoelen, trajectdoelen en de beschrijving van de periode: het eindproduct moet die doelen dekken en mag niets bevatten dat daarbuiten ligt. De titel is een korte, concrete opdrachtnaam (niet de titel van de periode). In "description" beschrijf je het eindproduct en de oplevervorm (wat en wanneer inleveren); in "criteria" concrete, toetsbare beoordelingscriteria per leerdoel.\n\n${input}\n\n` +
      `Antwoord als JSON: {"title": "...", "description": "...", "criteria": "..."}`
  );
  await logGeneration(userId, "final-assignment", input, JSON.stringify(result));
  const assignment = {
    title: asText(result.title),
    description: asText(result.description),
    criteria: asText(result.criteria),
  };
  return NextResponse.json({ assignment });
}

async function generateAssignments(
  userId: number,
  body: { lessonId: number; count?: number; context?: string }
) {
  const lesson = await db.lesson.findUnique({
    where: { id: Number(body.lessonId) },
    include: { goals: { include: { learningGoal: true } }, traject: true },
  });
  if (!lesson) throw new AiError("Les niet gevonden.", 404);
  const goalText =
    lesson.goals.map((lg) => `- ${lg.learningGoal.title}: ${lg.learningGoal.description}`).join("\n") ||
    "Geen leerdoelen gekoppeld.";
  const input = `Les: ${lesson.title} (vak: ${lesson.traject.subject}, ${lesson.durationMin} min)\nLeerdoelen:\n${goalText}\nAantal opdrachten: ${body.count || 3}\nExtra context: ${body.context || "geen"}`;
  const result = await aiJson<{ assignments: { title: string; description: string; type: string }[] }>(
    NL_SYSTEM,
    `Maak praktische lesopdrachten (individueel, duo of groep) die bij de onderstaande les passen en de leerdoelen oefenen/toetsen. Beschrijf elke opdracht concreet en uitvoerbaar.\n\n${input}\n\n` +
      `Antwoord als JSON: {"assignments": [{"title": "...", "description": "...", "type": "individueel|duo|groep|huiswerk"}]}`
  );
  await logGeneration(userId, "assignments", input, JSON.stringify(result));
  const assignments = (result.assignments ?? []).map((a) => ({
    title: asText(a.title),
    description: asText(a.description),
    type: asText(a.type) || "opdracht",
  }));
  return NextResponse.json({ assignments });
}
