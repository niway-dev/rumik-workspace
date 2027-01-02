// The consent notice for keeping imported people. See docs/features/linear-importer.md.

/**
 * Change it with every change of the text below: a key stores the version its owner saw, and the
 * server keeps people only for a key whose version is this one.
 */
export const PEOPLE_NOTICE_VERSION = "2027-01-02";

/** An imported person is deleted this many days after it was first stored, matched or not. */
export const PEOPLE_RETENTION_DAYS = 365;

export type PeopleNotice = {
  title: string;
  lines: readonly string[];
  consent: string;
};

export const PEOPLE_IMPORT_NOTICE: Record<"en" | "es", PeopleNotice> = {
  en: {
    title: "This stores personal data about people who are not members",
    lines: [
      "What: the name and email of people assigned to the issues you import.",
      "Why: to assign their issues to them when they join this workspace.",
      "Where: on the Rumik server. An email is never shown to agents or synced to apps. An agent sees the name, the number of issues and the member with the same email.",
      "How long: until their issues are assigned, and at most 12 months.",
      "How to delete: run rumik import people --team <team key> --forget.",
    ],
    consent:
      "Ticking people:import is your consent. It works only while you are an owner or admin of the workspace.",
  },
  es: {
    title: "Esto guarda datos personales de quienes no son miembros",
    lines: [
      "Qué: el nombre y el correo de las personas asignadas a las incidencias que importas.",
      "Para qué: asignarles sus incidencias cuando se unan a este espacio de trabajo.",
      "Dónde: en el servidor de Rumik. Un correo nunca se muestra a los agentes ni se sincroniza con las apps. Un agente ve el nombre, la cantidad de incidencias y el miembro con el mismo correo.",
      "Cuánto tiempo: hasta que sus incidencias se asignen, y como máximo 12 meses.",
      "Cómo borrarlo: ejecuta rumik import people --team <clave del equipo> --forget.",
    ],
    consent:
      "Marcar people:import es tu consentimiento. Solo funciona mientras seas propietario o administrador del espacio de trabajo.",
  },
};
