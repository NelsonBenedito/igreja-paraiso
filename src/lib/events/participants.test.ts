import { describe, expect, it } from 'vitest';
import { buildRegistrationParticipants } from './participants';
import type { PublicTicketFieldDto } from './types';

const idade: PublicTicketFieldDto = {
  fieldId: 'f-idade', key: 'idade', label: 'Idade', type: 'TEXT',
  options: null, termText: null, required: true,
};
const termos: PublicTicketFieldDto = {
  fieldId: 'f-termos', key: 'termos', label: 'Regulamento', type: 'TERMS',
  options: null, termText: 'texto', required: true,
};

describe('buildRegistrationParticipants', () => {
  it('cada pessoa leva as próprias respostas e os termos de quem preencheu', () => {
    const result = buildRegistrationParticipants([idade, termos], [
      { name: 'Maria', values: { 'f-idade': '40', 'f-termos': 'true' } },
      { name: ' Pedro ', values: { 'f-idade': '9' } },
    ]);
    expect(result).toEqual({
      ok: true,
      participants: [
        { name: 'Maria', fieldValues: [{ fieldId: 'f-idade', value: '40' }, { fieldId: 'f-termos', value: 'true' }] },
        { name: 'Pedro', fieldValues: [{ fieldId: 'f-idade', value: '9' }, { fieldId: 'f-termos', value: 'true' }] },
      ],
    });
  });

  it('pergunta obrigatória sem resposta aponta a pessoa', () => {
    const result = buildRegistrationParticipants([idade], [
      { name: 'Maria', values: { 'f-idade': '40' } },
      { name: 'Pedro', values: {} },
    ]);
    expect(result).toEqual({ ok: false, message: 'Pessoa 2: Campo obrigatório: Idade' });
  });

  it('exige o nome das outras pessoas', () => {
    const result = buildRegistrationParticipants([], [
      { name: 'Maria', values: {} },
      { name: '  ', values: {} },
    ]);
    expect(result).toEqual({ ok: false, message: 'Informe o nome da pessoa 2.' });
  });

  it('uma pessoa só mantém a mensagem sem prefixo', () => {
    const result = buildRegistrationParticipants([idade, termos], [
      { name: 'Maria', values: { 'f-idade': '40' } },
    ]);
    expect(result).toEqual({ ok: false, message: 'É necessário aceitar os termos: Regulamento' });
  });
});
