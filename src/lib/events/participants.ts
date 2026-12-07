import type { EventFieldValue, PublicTicketFieldDto } from './types';

/** Uma pessoa do formulário: nome e respostas por `fieldId`. */
export interface ParticipantInput {
  name: string;
  values: Record<string, string>;
}

export interface RegistrationParticipant {
  name: string;
  fieldValues: EventFieldValue[];
}

export type ParticipantsResult =
  | { ok: true; participants: RegistrationParticipant[] }
  | { ok: false; message: string };

function isAnswered(field: PublicTicketFieldDto, raw: string | undefined): boolean {
  const val = raw?.trim();
  if (field.type === 'TERMS' || field.type === 'CHECKBOX') return val === 'true';
  return Boolean(val);
}

/**
 * Monta uma inscrição por pessoa, cada uma com as próprias respostas.
 * A primeira pessoa é quem preenche; os termos que ela aceita valem para o
 * grupo (as demais não veem o campo de termos).
 */
export function buildRegistrationParticipants(
  fields: PublicTicketFieldDto[],
  people: ParticipantInput[],
): ParticipantsResult {
  const group = people.length > 1;
  const participants: RegistrationParticipant[] = [];

  for (const [i, person] of people.entries()) {
    const prefix = group ? `Pessoa ${i + 1}: ` : '';
    const name = person.name.trim();
    if (i > 0 && !name) {
      return { ok: false, message: `Informe o nome da pessoa ${i + 1}.` };
    }
    const valueOf = (f: PublicTicketFieldDto) =>
      f.type === 'TERMS' ? people[0].values[f.fieldId] : person.values[f.fieldId];

    const missing = fields.find(f => f.required && !isAnswered(f, valueOf(f)));
    if (missing) {
      return {
        ok: false,
        message:
          missing.type === 'TERMS'
            ? `É necessário aceitar os termos: ${missing.label}`
            : `${prefix}Campo obrigatório: ${missing.label}`,
      };
    }

    const fieldValues = fields
      .filter(f => {
        const val = valueOf(f)?.trim();
        if (!val) return false;
        if (f.type === 'TERMS' && val !== 'true') return false;
        return true;
      })
      .map(f => ({ fieldId: f.fieldId, value: valueOf(f)!.trim() }));

    participants.push({ name, fieldValues });
  }

  return { ok: true, participants };
}
