'use client';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { X, Loader2, CheckCircle2, AlertCircle, User, Mail, Phone, MessageSquare, Ticket, CreditCard, Copy, ExternalLink, QrCode, Users, Clock, Tag } from 'lucide-react';
import { createClient } from '@/utils/supabase/client';
import { submitEventRegistration, submitEventCheckout, submitValidateCoupon, pollOrderPayment } from '@/lib/events/data-client';
import { fetchEventTickets } from '@/lib/events/client';
import type {
    SiteEvent,
    PublicTicketTypeDto,
    PublicTicketFieldDto,
    EventCheckoutResponse,
    OrderPaymentStatus,
    BillingType,
    ValidateCouponResponse,
} from '@/lib/events/types';
import { eventCardContent, formatEventDate } from '@/lib/events/display';
import { selectableTicketId } from '@/lib/events/tickets';
import { buildRegistrationParticipants } from '@/lib/events/participants';
import { TermsField, type TermsFieldProps } from '@/components/TermsField';

export { TermsField, type TermsFieldProps };

interface Props {
    event: SiteEvent | null;
    onClose: () => void;
    onSuccess?: (eventId: string) => void;
}

type Status =
    | 'idle'
    | 'loading'
    | 'success'
    | 'awaiting_payment'
    | 'paid'
    | 'payment_failed'
    | 'sold_out'
    | 'error';

/** Campos satisfeitos por `payer` — a API não os espera em `fieldValues`. */
const SYSTEM_FIELD_KEYS = new Set(['name', 'email', 'phone', 'cpf']);

const PAYMENT_OPTIONS: Array<{ key: Exclude<BillingType, 'UNDEFINED'>; label: string; icon: React.ReactNode }> = [
    { key: 'PIX', label: 'PIX', icon: <QrCode size={16} /> },
    { key: 'BOLETO', label: 'Boleto', icon: <Ticket size={16} /> },
    { key: 'CREDIT_CARD', label: 'Cartão', icon: <CreditCard size={16} /> },
];

const inputClass =
    'w-full pl-11 pr-4 py-3.5 bg-paper-soft border border-hairline rounded-md text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:border-ink transition-colors';

const EventRegistrationModal: React.FC<Props> = ({ event, onClose, onSuccess }) => {
    const supabase = createClient();
    const [form, setForm] = useState({
        name: '', email: '', phone: '', message: '',
        cpf: '', billingType: 'PIX' as Exclude<BillingType, 'UNDEFINED'>,
    });
    const [status, setStatus] = useState<Status>('idle');
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const [tickets, setTickets] = useState<PublicTicketTypeDto[]>([]);
    const [isLoadingTickets, setIsLoadingTickets] = useState(false);
    /** Falha ao carregar ingressos: nunca cair no fluxo gratuito sem `ticketTypeId`. */
    const [ticketsError, setTicketsError] = useState(false);
    const [selectedTicketId, setSelectedTicketId] = useState<string | null>(null);
    const [quantity, setQuantity] = useState(1);
    const [holderNames, setHolderNames] = useState<string[]>([]);
    const [fieldValues, setFieldValues] = useState<Record<string, string>>({});
    /** Respostas das outras pessoas (índice = pessoa; o 0 fica vazio, é `fieldValues`). */
    const [extraFieldValues, setExtraFieldValues] = useState<Record<string, string>[]>([]);
    const [installmentCount, setInstallmentCount] = useState(1);
    const [checkoutResponse, setCheckoutResponse] = useState<EventCheckoutResponse | null>(null);
    const [paymentStatus, setPaymentStatus] = useState<OrderPaymentStatus>('PENDING');
    const [communityLink, setCommunityLink] = useState<string | null>(null);
    const [copied, setCopied] = useState(false);
    const [appliedCoupon, setAppliedCoupon] = useState<ValidateCouponResponse | null>(null);
    const [isCouponOpen, setIsCouponOpen] = useState(false);
    const [couponInput, setCouponInput] = useState('');
    const [isValidatingCoupon, setIsValidatingCoupon] = useState(false);
    const [couponError, setCouponError] = useState<string | null>(null);
    const pollAbortRef = useRef<AbortController | null>(null);
    const couponValidationSeq = useRef(0);

    const eventId = event?.id ?? null;

    useEffect(() => {
        if (!eventId) return;
        setIsLoadingTickets(true);
        let cancelled = false;
        fetchEventTickets(eventId)
            .then(res => {
                if (cancelled) return;
                const t = res.ticketTypes ?? [];
                setTickets(t);
                setTicketsError(false);
                setSelectedTicketId(current => selectableTicketId(t, current));
            })
            .catch(error => {
                if (cancelled) return;
                console.warn('[inscrição] não foi possível carregar os ingressos:', error);
                setTickets([]);
                setTicketsError(true);
            })
            .finally(() => { if (!cancelled) setIsLoadingTickets(false); });
        return () => { cancelled = true; };
    }, [eventId]);

    const selectedTicket = useMemo(
        () => tickets.find(t => t.id === selectedTicketId) ?? null,
        [tickets, selectedTicketId],
    );
    const unitPrice = selectedTicket ? selectedTicket.priceCents + selectedTicket.feeCents : 0;
    const isPaid = unitPrice > 0;

    /** Campos personalizados a pedir ao utilizador (os de sistema vêm de `payer`). */
    const customFields = useMemo<PublicTicketFieldDto[]>(
        () => (selectedTicket?.fields ?? []).filter(f => !SYSTEM_FIELD_KEYS.has(f.key)),
        [selectedTicket],
    );

    const maxQuantity = useMemo(() => {
        if (!selectedTicket) return 1;
        const limits = [selectedTicket.maxPerOrder || 1];
        if (selectedTicket.quantityRemaining != null) limits.push(selectedTicket.quantityRemaining);
        return Math.max(1, Math.min(...limits));
    }, [selectedTicket]);

    const minQuantity = Math.max(1, selectedTicket?.minPerOrder ?? 1);

    // Ao trocar de ingresso, os limites e campos mudam — repõe o que deixou de ser válido.
    useEffect(() => {
        if (!selectedTicket) return;
        const allowed = selectedTicket.allowedBillingTypes ?? [];
        if (allowed.length > 0 && !allowed.includes(form.billingType)) {
            const next = PAYMENT_OPTIONS.find(o => allowed.includes(o.key));
            if (next) setForm(f => ({ ...f, billingType: next.key }));
        }
        setQuantity(q => Math.min(Math.max(q, minQuantity), maxQuantity));
        setFieldValues({});
        setExtraFieldValues([]);
        setInstallmentCount(1);
    }, [selectedTicketId]); // eslint-disable-line react-hooks/exhaustive-deps

    // Mantém o número de caixas de nome alinhado com a quantidade escolhida.
    useEffect(() => {
        setHolderNames(prev => {
            const next = prev.slice(0, quantity);
            while (next.length < quantity) next.push('');
            return next;
        });
    }, [quantity]);

    useEffect(() => () => pollAbortRef.current?.abort(), []);

    const formatCurrency = (cents: number) =>
        new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100);

    const copyToClipboard = async (text: string) => {
        try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch {
            setErrorMessage('Não foi possível copiar. Selecione o código manualmente.');
        }
    };

    const startPolling = (orderId: string, evtId: string) => {
        pollAbortRef.current?.abort();
        const controller = new AbortController();
        pollAbortRef.current = controller;

        void pollOrderPayment(evtId, orderId, {
            signal: controller.signal,
            onUpdate: s => setPaymentStatus(s.status),
        }).then(final => {
            if (controller.signal.aborted) return;
            if (!final) return; // timeout — mantém o ecrã de aguardo
            setPaymentStatus(final.status);
            if (final.status === 'CONFIRMED') {
                setStatus('paid');
                onSuccess?.(evtId);
            } else {
                setStatus('payment_failed');
            }
        });
    };

    const validateCpf = (raw: string): string | null => {
        const digits = raw.replace(/\D/g, '');
        if (digits.length !== 11 || /^(\d)\1{10}$/.test(digits)) return null;
        // Dígitos verificadores — evita ida à API com CPF que já sabemos inválido.
        for (const [len, pos] of [[9, 10], [10, 11]] as const) {
            let sum = 0;
            for (let i = 0; i < len; i++) sum += Number(digits[i]) * (pos - i);
            const check = (sum * 10) % 11 % 10;
            if (check !== Number(digits[len])) return null;
        }
        return digits;
    };

    const appliedCouponCode = appliedCoupon?.code;

    // Recálculo dinâmico: revalida o cupom no backend ao alterar a quantidade ou ingresso
    useEffect(() => {
        if (!appliedCouponCode || !selectedTicketId || !eventId || !isPaid) return;
        let cancelled = false;
        const seq = ++couponValidationSeq.current;
        const cpfDigits = form.cpf ? validateCpf(form.cpf) ?? undefined : undefined;

        submitValidateCoupon(eventId, {
            code: appliedCouponCode,
            lines: [{ ticketTypeId: selectedTicketId, quantity }],
            cpf: cpfDigits,
        }).then(result => {
            if (cancelled || seq !== couponValidationSeq.current) return;
            if (result.ok && result.data.valid) {
                if (
                    result.data.eligibleTicketTypeIds &&
                    !result.data.eligibleTicketTypeIds.includes(selectedTicketId)
                ) {
                    setAppliedCoupon(null);
                    setCouponError('Este cupom não é aplicável ao ingresso selecionado.');
                    return;
                }
                setAppliedCoupon(result.data);
                setCouponError(null);
            } else {
                setAppliedCoupon(null);
                setCouponError(result.ok ? 'Cupom inválido.' : result.message);
            }
        });

        return () => {
            cancelled = true;
        };
    }, [quantity, selectedTicketId, appliedCouponCode, eventId, isPaid]); // eslint-disable-line react-hooks/exhaustive-deps

    // Limpa cupom se o ingresso selecionado não for pago
    useEffect(() => {
        if (!isPaid && appliedCoupon) {
            setAppliedCoupon(null);
            setCouponError(null);
            setIsCouponOpen(false);
        }
    }, [isPaid, appliedCoupon]);

    const handleApplyCoupon = async () => {
        const code = couponInput.trim();
        if (!code || !selectedTicketId || !eventId) return;
        setCouponError(null);
        setIsValidatingCoupon(true);
        const cpfDigits = form.cpf ? validateCpf(form.cpf) ?? undefined : undefined;

        const result = await submitValidateCoupon(eventId, {
            code,
            lines: [{ ticketTypeId: selectedTicketId, quantity }],
            cpf: cpfDigits,
        });

        setIsValidatingCoupon(false);

        if (result.ok) {
            if (!result.data.valid) {
                setCouponError('Cupom inválido ou inativo.');
                return;
            }
            if (
                result.data.eligibleTicketTypeIds &&
                !result.data.eligibleTicketTypeIds.includes(selectedTicketId)
            ) {
                setCouponError('Este cupom não é aplicável ao ingresso selecionado.');
                return;
            }
            setAppliedCoupon(result.data);
            setCouponError(null);
            setIsCouponOpen(false);
        } else {
            setCouponError(result.message);
        }
    };

    const handleRemoveCoupon = () => {
        setAppliedCoupon(null);
        setCouponError(null);
    };

    const subtotalCents = unitPrice * quantity;
    const discountCents = appliedCoupon ? Math.min(appliedCoupon.discountCents, subtotalCents) : 0;
    const finalTotalCents = Math.max(0, subtotalCents - discountCents);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!event || ticketsError) return;
        if (tickets.length > 0 && (!selectedTicket || selectedTicket.isSoldOut)) return;
        setErrorMessage(null);

        // Gratuito com várias pessoas: uma inscrição por pessoa, cada uma com
        // o próprio nome e as próprias respostas.
        const people = !isPaid && quantity > 1
            ? Array.from({ length: quantity }, (_, i) => i === 0
                ? { name: form.name, values: fieldValues }
                : { name: holderNames[i] ?? '', values: extraFieldValues[i] ?? {} })
            : [{ name: form.name, values: fieldValues }];
        const built = buildRegistrationParticipants(customFields, people);
        if (!built.ok) {
            setErrorMessage(built.message);
            return;
        }
        const apiFieldValues = built.participants[0].fieldValues;

        setStatus('loading');
        const { data: { user } } = await supabase.auth.getUser();

        if (isPaid && selectedTicketId) {
            const cpf = validateCpf(form.cpf);
            if (!cpf) {
                setErrorMessage('Informe um CPF válido.');
                setStatus('idle');
                return;
            }

            const result = await submitEventCheckout(event.id, {
                payer: {
                    name: form.name.trim(),
                    email: form.email.trim().toLowerCase(),
                    phone: form.phone.trim() || undefined,
                    cpf,
                },
                lines: [{
                    ticketTypeId: selectedTicketId,
                    quantity,
                    holderNames: holderNames.map(n => n.trim()), // sem filtrar: índice = ingresso
                }],
                billingType: form.billingType,
                ...(form.billingType === 'CREDIT_CARD' && finalTotalCents > 0 ? { installmentCount } : {}),
                ...(apiFieldValues.length > 0 ? { fieldValues: apiFieldValues } : {}),
                ...(appliedCoupon ? { couponCode: appliedCoupon.code } : {}),
            });

            if (result.ok) {
                setCheckoutResponse(result.data);
                if (result.data.status === 'CONFIRMED') {
                    setPaymentStatus('CONFIRMED');
                    setStatus('paid');
                    onSuccess?.(event.id);
                } else {
                    setStatus('awaiting_payment');
                    startPolling(result.data.orderId, event.id);
                }
            } else if (result.reason === 'sold_out') {
                setStatus('sold_out');
            } else {
                setErrorMessage(result.message ?? null);
                setStatus('error');
            }
        } else {
            const result = await submitEventRegistration(event.id, {
                name: form.name.trim(),
                email: form.email.trim().toLowerCase(),
                phone: form.phone.trim() || null,
                message: form.message.trim() || null,
                userId: user?.id ?? null,
                ticketTypeId: selectedTicketId,
                ...(built.participants.length > 1
                    ? { participants: built.participants }
                    : apiFieldValues.length > 0 ? { fieldValues: apiFieldValues } : {}),
            });

            if (result.ok) {
                setCommunityLink(result.communityLink);
                setStatus('success');
                onSuccess?.(event.id);
            } else if (result.reason === 'sold_out') {
                setStatus('sold_out');
            } else {
                setErrorMessage(result.message ?? null);
                setStatus('error');
            }
        }
    };

    const reset = () => {
        pollAbortRef.current?.abort();
        setForm(f => ({ ...f, cpf: '' }));
        setStatus('idle');
        setErrorMessage(null);
        setCheckoutResponse(null);
        setPaymentStatus('PENDING');
    };

    /** Mantém o e-mail de contato e limpa os dados da pessoa para inscrever outra. */
    const registerAnother = () => {
        setForm(f => ({ ...f, name: '', phone: '', message: '' }));
        setFieldValues({});
        setExtraFieldValues([]);
        setHolderNames([]);
        setQuantity(minQuantity);
        setCommunityLink(null);
        void refetchTickets();
    };

    const refetchTickets = async () => {
        if (!event) return;
        setStatus('idle');
        setTicketsError(false);
        setIsLoadingTickets(true);
        try {
            const res = await fetchEventTickets(event.id);
            const t = res.ticketTypes ?? [];
            setTickets(t);
            setSelectedTicketId(current => selectableTicketId(t, current));
        } catch (error) {
            console.warn('[inscrição] não foi possível carregar os ingressos:', error);
            setTickets([]);
            setTicketsError(true);
        } finally {
            setIsLoadingTickets(false);
        }
    };

    if (!event) return null;

    const { imageUrl: headerImageUrl, tag: headerTag } = eventCardContent(event);
    const pix = checkoutResponse?.pix;
    const hasPixData = !!(pix?.payload || pix?.encodedImage);

    /** `person` = índice da pessoa no grupo; 0 é quem preenche. */
    const renderCustomField = (field: PublicTicketFieldDto, person = 0) => {
        const value = (person === 0 ? fieldValues : extraFieldValues[person] ?? {})[field.fieldId] ?? '';
        const set = (v: string) => person === 0
            ? setFieldValues(prev => ({ ...prev, [field.fieldId]: v }))
            : setExtraFieldValues(prev => {
                const next = [...prev];
                next[person] = { ...(next[person] ?? {}), [field.fieldId]: v };
                return next;
            });
        const base = 'w-full px-4 py-3.5 bg-paper-soft border border-hairline rounded-md text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:border-ink transition-colors';

        if (field.type === 'TERMS') {
            return (
                <TermsField
                    key={field.fieldId}
                    field={field}
                    value={value === 'true'}
                    onChange={agreed => set(agreed ? 'true' : '')}
                    error={errorMessage?.includes(field.label) ? errorMessage : undefined}
                />
            );
        }

        return (
            <div key={field.fieldId} className="space-y-1.5">
                <label className="text-xs font-medium text-ink-muted uppercase tracking-[0.16em]">
                    {field.label}{field.required && <span className="text-red-500 ml-1">*</span>}
                </label>
                {field.type === 'SELECT' ? (
                    <select required={field.required} value={value} onChange={e => set(e.target.value)} className={base}>
                        <option value="">Selecione…</option>
                        {(field.options ?? []).map(opt => <option key={opt} value={opt}>{opt}</option>)}
                    </select>
                ) : field.type === 'TEXTAREA' ? (
                    <textarea rows={2} required={field.required} value={value} onChange={e => set(e.target.value)} className={`${base} resize-none`} />
                ) : field.type === 'CHECKBOX' ? (
                    <label className="flex items-center gap-3 text-sm text-ink-muted cursor-pointer">
                        <input
                            type="checkbox"
                            required={field.required}
                            checked={value === 'true'}
                            onChange={e => set(e.target.checked ? 'true' : '')}
                            className="w-4 h-4 accent-paraiso-green"
                        />
                        {field.label}
                    </label>
                ) : (
                    <input
                        type={field.type === 'EMAIL' ? 'email' : field.type === 'PHONE' ? 'tel' : 'text'}
                        required={field.required}
                        value={value}
                        onChange={e => set(e.target.value)}
                        className={base}
                    />
                )}
            </div>
        );
    };

    return (
        <AnimatePresence>
            {event && (
                <>
                    <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        className="fixed inset-0 z-50 bg-black/60"
                        onClick={status === 'awaiting_payment' ? undefined : onClose}
                    />

                    <motion.div
                        initial={{ opacity: 0, scale: 0.95, y: 20 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.95, y: 20 }}
                        transition={{ type: 'spring', stiffness: 300, damping: 30 }}
                        className="fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none"
                    >
                        <div className="relative w-full max-w-lg bg-paper text-ink font-display border border-hairline rounded-md overflow-hidden pointer-events-auto max-h-[90vh] overflow-y-auto">

                            {/* Header */}
                            <div
                                className="relative h-36 flex items-end p-6 shrink-0"
                                style={{
                                    background: headerImageUrl
                                        ? `linear-gradient(to bottom, transparent 0%, rgba(0,0,0,0.7) 100%), url(${headerImageUrl}) center/cover`
                                        : 'linear-gradient(135deg, #2B4364 0%, #7C9A40 100%)',
                                }}
                            >
                                <div className="flex-1">
                                    {headerTag && (
                                        <span className="px-2.5 py-1 bg-paraiso-green text-white text-[11px] font-medium uppercase tracking-[0.12em] rounded-full mb-2 inline-block">
                                            {headerTag}
                                        </span>
                                    )}
                                    <h2 className="text-2xl font-semibold tracking-[-0.03em] text-white leading-tight">{event.title}</h2>
                                    <p className="text-white/70 text-xs mt-1">{formatEventDate(event.date)}</p>
                                </div>
                                <button
                                    onClick={onClose}
                                    className="absolute top-4 right-4 p-2 rounded-full bg-black/30 text-white hover:bg-black/50 transition-all"
                                >
                                    <X size={16} />
                                </button>
                            </div>

                            <div className="p-6">
                                {/* Inscrição gratuita confirmada */}
                                {status === 'success' && (
                                    <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="text-center py-6 space-y-6">
                                        <CheckCircle2 className="w-12 h-12 text-detail mx-auto" />
                                        <div>
                                            <h3 className="text-2xl font-semibold tracking-[-0.03em] text-ink mb-2">Inscrição confirmada!</h3>
                                            <p className="text-ink-muted text-sm leading-relaxed mb-4">
                                                Sua inscrição para <strong>{event.title}</strong> foi realizada com sucesso.
                                                Pode inscrever outras pessoas usando o mesmo e-mail.
                                            </p>
                                            {communityLink && (
                                                <a
                                                    href={communityLink}
                                                    target="_blank"
                                                    rel="noreferrer"
                                                    className="w-full py-4 bg-ink text-paper font-medium text-sm rounded-full flex items-center justify-center gap-2 hover:opacity-90 transition-opacity"
                                                >
                                                    <Users size={18} /> Entrar no grupo
                                                </a>
                                            )}
                                        </div>
                                        <div className="flex gap-3">
                                            <button onClick={registerAnother} className="flex-1 px-4 py-3 border border-hairline text-ink font-medium text-sm rounded-full hover:border-ink/30 transition-colors">
                                                Inscrever outra pessoa
                                            </button>
                                            <button onClick={onClose} className="flex-1 px-4 py-3 bg-ink text-paper font-medium text-sm rounded-full hover:opacity-90 transition-opacity">
                                                Fechar
                                            </button>
                                        </div>
                                    </motion.div>
                                )}

                                {/* Aguardando pagamento */}
                                {status === 'awaiting_payment' && checkoutResponse && (
                                    <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="space-y-5">
                                        <div className="text-center">
                                            <Clock className="w-10 h-10 text-ink-muted mx-auto mb-3" />
                                            <h3 className="text-2xl font-semibold tracking-[-0.03em] text-ink mb-1">Aguardando pagamento</h3>
                                            <p className="text-ink-muted text-sm">
                                                Sua vaga fica reservada até a confirmação. Não feche esta janela.
                                            </p>
                                            <p className="text-lg font-semibold text-ink mt-3">
                                                {formatCurrency(Math.round(checkoutResponse.value * 100))}
                                            </p>
                                        </div>

                                        {hasPixData && (
                                             <div className="bg-paper-soft p-4 rounded-md border border-hairline space-y-4">
                                                <p className="text-sm font-medium text-ink flex items-center justify-center gap-2">
                                                    <QrCode size={18} /> Pague via PIX
                                                </p>
                                                {pix?.encodedImage && (
                                                    /* eslint-disable-next-line @next/next/no-img-element */
                                                    <img
                                                        src={`data:image/png;base64,${pix.encodedImage}`}
                                                        alt="QR Code PIX"
                                                        className="w-48 h-48 mx-auto rounded-lg bg-white"
                                                    />
                                                )}
                                                {pix?.payload && (
                                                    <button
                                                        onClick={() => copyToClipboard(pix.payload!)}
                                                        className="w-full py-3 bg-paper text-ink text-sm font-medium rounded-full border border-hairline hover:border-ink/30 transition-colors flex items-center justify-center gap-2"
                                                    >
                                                        <Copy size={16} /> {copied ? 'Código copiado!' : 'Copiar código PIX'}
                                                    </button>
                                                )}
                                            </div>
                                        )}

                                        {(checkoutResponse.bankSlipUrl || checkoutResponse.invoiceUrl) && (
                                            <a
                                                href={checkoutResponse.bankSlipUrl || checkoutResponse.invoiceUrl || '#'}
                                                target="_blank"
                                                rel="noreferrer"
                                                className="w-full py-4 bg-ink text-paper font-medium text-sm rounded-full flex items-center justify-center gap-2 hover:opacity-90 transition-opacity"
                                            >
                                                <ExternalLink size={18} /> Acessar cobrança
                                            </a>
                                        )}

                                        {!hasPixData && !checkoutResponse.bankSlipUrl && !checkoutResponse.invoiceUrl && (
                                            <p className="text-xs text-center text-ink-muted bg-paper-soft border border-hairline p-3 rounded-md">
                                                Não recebemos os dados de pagamento. Verifique seu e-mail ou entre em contato com a igreja
                                                informando o pedido <strong>{checkoutResponse.orderId}</strong>.
                                            </p>
                                        )}

                                        <p className="text-xs text-center text-ink-muted flex items-center justify-center gap-2">
                                            <Loader2 size={14} className="animate-spin" />
                                            Verificando pagamento automaticamente…
                                        </p>
                                        <p className="text-[11px] text-center text-ink-muted">
                                            Pedido: {checkoutResponse.orderId}
                                        </p>
                                    </motion.div>
                                )}

                                {/* Pagamento ou inscrição confirmada */}
                                {status === 'paid' && (
                                    <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="text-center py-6 space-y-6">
                                        <CheckCircle2 className="w-12 h-12 text-detail mx-auto" />
                                        <div>
                                            <h3 className="text-2xl font-semibold tracking-[-0.03em] text-ink mb-2">
                                                {finalTotalCents === 0 ? 'Inscrição confirmada!' : 'Pagamento confirmado!'}
                                            </h3>
                                            <p className="text-ink-muted text-sm leading-relaxed">
                                                Sua inscrição para <strong>{event.title}</strong> está garantida.
                                                Os bilhetes foram enviados para <strong>{form.email.trim().toLowerCase()}</strong>.
                                            </p>
                                        </div>
                                        <button onClick={onClose} className="px-8 py-3 w-full bg-ink text-paper font-medium text-sm rounded-full hover:opacity-90 transition-opacity">
                                            Fechar
                                        </button>
                                    </motion.div>
                                )}

                                {/* Pagamento falhou ou expirou */}
                                {status === 'payment_failed' && (
                                    <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="text-center py-6 space-y-4">
                                        <AlertCircle className="w-12 h-12 text-red-600 dark:text-red-400 mx-auto" />
                                        <div>
                                            <h3 className="text-2xl font-semibold tracking-[-0.03em] text-ink mb-2">
                                                {paymentStatus === 'EXPIRED' ? 'Cobrança expirada' : 'Pagamento não concluído'}
                                            </h3>
                                            <p className="text-ink-muted text-sm">
                                                {paymentStatus === 'EXPIRED'
                                                    ? 'O prazo para pagamento terminou e a reserva foi liberada.'
                                                    : 'Não conseguimos confirmar seu pagamento.'} Você pode tentar novamente.
                                            </p>
                                        </div>
                                        <button onClick={reset} className="px-8 py-3 w-full bg-ink text-paper font-medium text-sm rounded-full hover:opacity-90 transition-opacity">
                                            Tentar novamente
                                        </button>
                                    </motion.div>
                                )}

                                {/* Esgotado durante o checkout */}
                                {status === 'sold_out' && (
                                    <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="text-center py-6 space-y-4">
                                        <AlertCircle className="w-12 h-12 text-ink-muted mx-auto" />
                                        <div>
                                            <h3 className="text-2xl font-semibold tracking-[-0.03em] text-ink mb-2">Ingressos esgotados</h3>
                                            <p className="text-ink-muted text-sm">
                                                As últimas vagas foram preenchidas enquanto você preenchia o formulário.
                                            </p>
                                        </div>
                                        <button onClick={refetchTickets} className="px-8 py-3 w-full bg-ink text-paper font-medium text-sm rounded-full hover:opacity-90 transition-opacity">
                                            Ver ingressos disponíveis
                                        </button>
                                    </motion.div>
                                )}

                                {/* Erro */}
                                {status === 'error' && (
                                    <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="text-center py-6 space-y-4">
                                        <AlertCircle className="w-12 h-12 text-red-600 dark:text-red-400 mx-auto" />
                                        <div>
                                            <h3 className="text-2xl font-semibold tracking-[-0.03em] text-ink mb-2">Ocorreu um erro</h3>
                                            <p className="text-ink-muted text-sm">
                                                {errorMessage ?? 'Não foi possível realizar sua inscrição. Tente novamente.'}
                                            </p>
                                        </div>
                                        <button onClick={reset} className="px-8 py-3 bg-ink text-paper font-medium text-sm rounded-full hover:opacity-90 transition-opacity">
                                            Tentar novamente
                                        </button>
                                    </motion.div>
                                )}

                                {/* Falha ao carregar ingressos */}
                                {ticketsError && (status === 'idle' || status === 'loading') && (
                                    <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="text-center py-6 space-y-4">
                                        <AlertCircle className="w-12 h-12 text-red-600 dark:text-red-400 mx-auto" />
                                        <div>
                                            <h3 className="text-2xl font-semibold tracking-[-0.03em] text-ink mb-2">Ocorreu um erro</h3>
                                            <p className="text-ink-muted text-sm">
                                                Não foi possível carregar os ingressos. Tente novamente.
                                            </p>
                                        </div>
                                        <button onClick={refetchTickets} className="px-8 py-3 bg-ink text-paper font-medium text-sm rounded-full hover:opacity-90 transition-opacity">
                                            Tentar novamente
                                        </button>
                                    </motion.div>
                                )}

                                {/* Formulário */}
                                {!ticketsError && (status === 'idle' || status === 'loading') && (
                                    <form onSubmit={handleSubmit} className="space-y-4">
                                        <p className="text-ink-muted text-sm mb-4">
                                            Preencha seus dados para garantir sua vaga.
                                        </p>

                                        {isLoadingTickets ? (
                                            <div className="flex items-center justify-center py-4">
                                                <Loader2 size={24} className="animate-spin text-detail" />
                                            </div>
                                        ) : tickets.length > 0 ? (
                                            <div className="space-y-2 mb-6">
                                                <label className="text-xs font-medium text-ink-muted uppercase tracking-[0.16em]">
                                                    Selecione o Ingresso
                                                </label>
                                                <div className="space-y-2">
                                                    {tickets.map(ticket => {
                                                        const price = ticket.priceCents + ticket.feeCents;
                                                        const isSelected = selectedTicketId === ticket.id;
                                                        const soldOut = ticket.isSoldOut;
                                                        return (
                                                            <div
                                                                key={ticket.id}
                                                                onClick={() => !soldOut && setSelectedTicketId(ticket.id)}
                                                                className={`border p-4 rounded-md flex items-center justify-between transition-all ${
                                                                    soldOut
                                                                        ? 'opacity-50 cursor-not-allowed border-hairline'
                                                                        : isSelected
                                                                            ? 'cursor-pointer border-paraiso-green bg-paper-soft'
                                                                            : 'cursor-pointer border-hairline hover:border-ink/30'
                                                                }`}
                                                            >
                                                                <div className="flex items-center gap-3">
                                                                    <div className={`w-5 h-5 rounded-full border-2 flex items-center justify-center ${isSelected ? 'border-paraiso-green' : 'border-hairline'}`}>
                                                                        {isSelected && <div className="w-2.5 h-2.5 rounded-full bg-paraiso-green" />}
                                                                    </div>
                                                                    <div>
                                                                        <h4 className={`font-bold text-sm ${isSelected ? 'text-detail' : 'text-ink'}`}>
                                                                            {ticket.name}
                                                                            {soldOut && <span className="ml-2 text-xs text-red-500 font-bold">Esgotado</span>}
                                                                        </h4>
                                                                        {ticket.description && (
                                                                            <p className="text-xs text-ink-muted line-clamp-1">{ticket.description}</p>
                                                                        )}
                                                                        {ticket.quantityRemaining != null && !soldOut && (
                                                                            <p className="text-[11px] text-ink-muted mt-0.5">
                                                                                {ticket.quantityRemaining} restante{ticket.quantityRemaining !== 1 ? 's' : ''}
                                                                            </p>
                                                                        )}
                                                                    </div>
                                                                </div>
                                                                <div className="text-right">
                                                                    <span className="font-semibold text-ink">
                                                                        {price > 0 ? formatCurrency(price) : 'Grátis'}
                                                                    </span>
                                                                </div>
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            </div>
                                        ) : null}

                                        {/* Quantidade — só quando o ingresso permite mais de um */}
                                        {selectedTicket && maxQuantity > 1 && (
                                            <div className="flex items-center justify-between bg-paper-soft border border-hairline rounded-md px-4 py-3">
                                                <div>
                                                    <label className="text-xs font-medium text-ink-muted uppercase tracking-[0.16em] block">
                                                        Quantidade
                                                    </label>
                                                    <span className="text-[11px] text-ink-muted">
                                                        {minQuantity > 1 && `mín. ${minQuantity} · `}máx. {maxQuantity}
                                                    </span>
                                                </div>
                                                <div className="flex items-center gap-3">
                                                    <button
                                                        type="button"
                                                        onClick={() => setQuantity(q => Math.max(minQuantity, q - 1))}
                                                        disabled={quantity <= minQuantity}
                                                        className="w-9 h-9 rounded-full border border-hairline text-ink font-semibold disabled:opacity-40 hover:border-ink/30 transition-colors"
                                                    >−</button>
                                                    <span className="w-8 text-center font-semibold text-ink">{quantity}</span>
                                                    <button
                                                        type="button"
                                                        onClick={() => setQuantity(q => Math.min(maxQuantity, q + 1))}
                                                        disabled={quantity >= maxQuantity}
                                                        className="w-9 h-9 rounded-full border border-hairline text-ink font-semibold disabled:opacity-40 hover:border-ink/30 transition-colors"
                                                    >+</button>
                                                </div>
                                            </div>
                                        )}

                                        {/* Nome */}
                                        <div className="relative">
                                            <User className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-muted" />
                                            <input
                                                required
                                                type="text"
                                                placeholder="Seu nome completo"
                                                value={form.name}
                                                onChange={(e) => setForm({ ...form, name: e.target.value })}
                                                className={inputClass}
                                            />
                                        </div>

                                        {/* Email */}
                                        <div className="relative">
                                            <Mail className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-muted" />
                                            <input
                                                required
                                                type="email"
                                                placeholder="Seu e-mail"
                                                value={form.email}
                                                onChange={(e) => setForm({ ...form, email: e.target.value })}
                                                className={inputClass}
                                            />
                                        </div>

                                        {/* Telefone */}
                                        <div className="relative">
                                            <Phone className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-muted" />
                                            <input
                                                type="tel"
                                                placeholder="Telefone / WhatsApp (opcional)"
                                                value={form.phone}
                                                onChange={(e) => setForm({ ...form, phone: e.target.value })}
                                                className={inputClass}
                                            />
                                        </div>

                                        {/* Nome de cada participante (pago: um pedido, vários ingressos) */}
                                        {isPaid && quantity > 1 && (
                                            <div className="space-y-2">
                                                <label className="text-xs font-medium text-ink-muted uppercase tracking-[0.16em]">
                                                    Nome dos participantes
                                                </label>
                                                {Array.from({ length: quantity }).map((_, i) => (
                                                    <div key={i} className="relative">
                                                        <Users className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-muted" />
                                                        <input
                                                            type="text"
                                                            placeholder={i === 0 ? `Ingresso 1 (você)` : `Ingresso ${i + 1}`}
                                                            value={holderNames[i] ?? ''}
                                                            onChange={(e) => setHolderNames(prev => {
                                                                const next = [...prev];
                                                                next[i] = e.target.value;
                                                                return next;
                                                            })}
                                                            className={inputClass}
                                                        />
                                                    </div>
                                                ))}
                                                <p className="text-[11px] text-ink-muted">
                                                    Em branco, o ingresso fica no nome do responsável pela compra.
                                                </p>
                                            </div>
                                        )}

                                        {/* Campos personalizados do ingresso */}
                                        {customFields.length > 0 && (
                                            <div className="space-y-4 pt-2">
                                                {!isPaid && quantity > 1 && (
                                                    <p className="text-xs font-medium text-ink uppercase tracking-[0.16em]">
                                                        Pessoa 1 (você)
                                                    </p>
                                                )}
                                                {customFields.map(f => renderCustomField(f))}
                                            </div>
                                        )}

                                        {/* Gratuito com várias pessoas: nome e perguntas de cada uma */}
                                        {!isPaid && quantity > 1 && Array.from({ length: quantity - 1 }, (_, k) => k + 1).map(i => (
                                            <div key={i} className="space-y-4 pt-4 border-t border-hairline">
                                                <p className="text-xs font-medium text-ink uppercase tracking-[0.16em]">
                                                    Pessoa {i + 1}
                                                </p>
                                                <div className="relative">
                                                    <Users className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-muted" />
                                                    <input
                                                        type="text"
                                                        required
                                                        placeholder="Nome completo"
                                                        value={holderNames[i] ?? ''}
                                                        onChange={(e) => setHolderNames(prev => {
                                                            const next = [...prev];
                                                            next[i] = e.target.value;
                                                            return next;
                                                        })}
                                                        className={inputClass}
                                                    />
                                                </div>
                                                {customFields
                                                    .filter(f => f.type !== 'TERMS')
                                                    .map(f => renderCustomField(f, i))}
                                            </div>
                                        ))}

                                        <AnimatePresence>
                                            {isPaid && (
                                                <motion.div
                                                    initial={{ opacity: 0, height: 0 }}
                                                    animate={{ opacity: 1, height: 'auto' }}
                                                    exit={{ opacity: 0, height: 0 }}
                                                    className="space-y-4 overflow-hidden"
                                                >
                                                    {/* CPF */}
                                                    <div className="relative mt-4">
                                                        <User className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-muted" />
                                                        <input
                                                            required={isPaid}
                                                            type="text"
                                                            placeholder="CPF (obrigatório para eventos pagos)"
                                                            value={form.cpf}
                                                            onChange={(e) => setForm({ ...form, cpf: e.target.value })}
                                                            className={inputClass}
                                                            maxLength={14}
                                                        />
                                                    </div>

                                                    {/* Forma de pagamento — oculta quando o cupom concede 100% de desconto */}
                                                    {finalTotalCents > 0 && (() => {
                                                        const allowed = selectedTicket?.allowedBillingTypes ?? [];
                                                        const options = allowed.length === 0
                                                            ? PAYMENT_OPTIONS
                                                            : PAYMENT_OPTIONS.filter(o => allowed.includes(o.key));

                                                        return options.length > 0 ? (
                                                            <div className="space-y-2">
                                                                <label className="text-xs font-medium text-ink-muted uppercase tracking-[0.16em]">
                                                                    Forma de Pagamento
                                                                </label>
                                                                <div className={`grid gap-2 ${options.length === 1 ? 'grid-cols-1' : options.length === 2 ? 'grid-cols-2' : 'grid-cols-3'}`}>
                                                                    {options.map(opt => (
                                                                        <button
                                                                            key={opt.key}
                                                                            type="button"
                                                                            onClick={() => setForm({ ...form, billingType: opt.key })}
                                                                            className={`py-3 px-2 rounded-md border text-sm font-medium flex items-center justify-center gap-2 transition-all ${
                                                                                form.billingType === opt.key
                                                                                    ? 'border-paraiso-green bg-paper-soft text-ink'
                                                                                    : 'border-hairline text-ink-muted hover:border-ink/30'
                                                                            }`}
                                                                        >
                                                                            {opt.icon} {opt.label}
                                                                        </button>
                                                                    ))}
                                                                </div>
                                                            </div>
                                                        ) : null;
                                                    })()}

                                                    {/* Parcelamento — só no cartão, se o total for > 0 e se o ingresso permitir */}
                                                    {finalTotalCents > 0 && form.billingType === 'CREDIT_CARD' && (selectedTicket?.maxInstallments ?? 1) > 1 && (
                                                        <div className="space-y-2">
                                                            <label className="text-xs font-medium text-ink-muted uppercase tracking-[0.16em]">
                                                                Parcelamento
                                                            </label>
                                                            <select
                                                                value={installmentCount}
                                                                onChange={(e) => setInstallmentCount(Number(e.target.value))}
                                                                className="w-full px-4 py-3.5 bg-paper-soft border border-hairline rounded-md text-sm text-ink focus:outline-none focus:border-ink transition-colors"
                                                            >
                                                                {Array.from({ length: selectedTicket?.maxInstallments ?? 1 }).map((_, i) => (
                                                                    <option key={i + 1} value={i + 1}>
                                                                        {i + 1}x de {formatCurrency(Math.round(finalTotalCents / (i + 1)))}
                                                                        {i === 0 ? ' (à vista)' : ''}
                                                                    </option>
                                                                ))}
                                                            </select>
                                                        </div>
                                                    )}
                                                </motion.div>
                                            )}
                                        </AnimatePresence>

                                        {/* Mensagem */}
                                        <div className="relative mt-4">
                                            <MessageSquare className="absolute left-4 top-3.5 w-4 h-4 text-ink-muted" />
                                            <textarea
                                                rows={2}
                                                placeholder="Alguma observação? (opcional)"
                                                value={form.message}
                                                onChange={(e) => setForm({ ...form, message: e.target.value })}
                                                className={`${inputClass} resize-none`}
                                            />
                                        </div>

                                        {/* Cupom de desconto */}
                                        {isPaid && (
                                            <div className="pt-2">
                                                {!appliedCoupon ? (
                                                    !isCouponOpen ? (
                                                        <button
                                                            type="button"
                                                            onClick={() => setIsCouponOpen(true)}
                                                            className="text-xs font-medium text-ink border-b border-current pb-0.5 hover:text-detail flex items-center gap-1.5 transition-colors"
                                                        >
                                                            <Tag size={13} /> Possui um cupom de desconto?
                                                        </button>
                                                    ) : (
                                                        <div className="space-y-2">
                                                            <div className="flex items-center justify-between">
                                                                <label className="text-xs font-medium text-ink-muted uppercase tracking-[0.16em] flex items-center gap-1.5">
                                                                    <Tag size={13} className="text-detail" /> Cupom de Desconto
                                                                </label>
                                                                <button
                                                                    type="button"
                                                                    onClick={() => {
                                                                        setIsCouponOpen(false);
                                                                        setCouponError(null);
                                                                    }}
                                                                    className="text-[11px] text-ink-muted hover:text-ink"
                                                                >
                                                                    Cancelar
                                                                </button>
                                                            </div>
                                                            <div className="flex gap-2">
                                                                <input
                                                                    type="text"
                                                                    placeholder="CÓDIGO DO CUPOM"
                                                                    value={couponInput}
                                                                    onChange={(e) => {
                                                                        setCouponInput(e.target.value.toUpperCase());
                                                                        setCouponError(null);
                                                                    }}
                                                                    onKeyDown={(e) => {
                                                                        if (e.key === 'Enter') {
                                                                            e.preventDefault();
                                                                            handleApplyCoupon();
                                                                        }
                                                                    }}
                                                                    disabled={isValidatingCoupon}
                                                                    className="flex-1 px-4 py-2.5 bg-paper-soft border border-hairline rounded-md text-sm font-medium uppercase placeholder:normal-case placeholder:font-normal text-ink focus:outline-none focus:border-ink transition-colors"
                                                                />
                                                                <button
                                                                    type="button"
                                                                    onClick={handleApplyCoupon}
                                                                    disabled={!couponInput.trim() || isValidatingCoupon}
                                                                    className="px-5 py-2.5 bg-ink text-paper font-medium text-sm rounded-full hover:opacity-90 transition-opacity disabled:opacity-50 flex items-center gap-1.5 shrink-0"
                                                                >
                                                                    {isValidatingCoupon ? (
                                                                        <Loader2 size={14} className="animate-spin" />
                                                                    ) : (
                                                                        'Aplicar'
                                                                    )}
                                                                </button>
                                                            </div>
                                                            {couponError && (
                                                                <p className="text-xs text-red-600 dark:text-red-400 font-medium flex items-center gap-1.5">
                                                                    <AlertCircle size={13} className="shrink-0" />
                                                                    {couponError}
                                                                </p>
                                                            )}
                                                        </div>
                                                    )
                                                ) : (
                                                    <div className="flex items-center justify-between p-3 bg-paper-soft border border-hairline rounded-md text-ink">
                                                        <div className="flex items-center gap-2 text-xs font-medium">
                                                            <Tag size={14} className="text-detail shrink-0" />
                                                            <span>
                                                                Cupom <strong className="font-semibold">{appliedCoupon.code}</strong> aplicado (-{formatCurrency(appliedCoupon.discountCents)})
                                                            </span>
                                                        </div>
                                                        <button
                                                            type="button"
                                                            onClick={handleRemoveCoupon}
                                                            title="Remover cupom"
                                                            className="p-1 rounded-full text-ink-muted hover:text-ink transition-colors"
                                                        >
                                                            <X size={14} />
                                                        </button>
                                                    </div>
                                                )}
                                            </div>
                                        )}

                                        {errorMessage && (
                                            <p className="text-xs text-red-600 dark:text-red-400 border border-red-600/30 dark:border-red-400/30 p-3 rounded-md flex items-center gap-2">
                                                <AlertCircle size={14} className="shrink-0" /> {errorMessage}
                                            </p>
                                        )}

                                        {/* Resumo financeiro */}
                                        {isPaid && (
                                            <div className="pt-3 border-t border-hairline space-y-1.5">
                                                {appliedCoupon ? (
                                                    <>
                                                        <div className="flex items-center justify-between text-xs text-ink-muted">
                                                            <span>Subtotal dos ingressos</span>
                                                            <span className="font-medium text-ink">{formatCurrency(subtotalCents)}</span>
                                                        </div>
                                                        <div className="flex items-center justify-between text-xs text-detail font-medium">
                                                            <span>Desconto (Cupom)</span>
                                                            <span>- {formatCurrency(appliedCoupon.discountCents)}</span>
                                                        </div>
                                                        <div className="flex items-center justify-between pt-2 border-t border-hairline">
                                                            <span className="text-xs font-medium text-ink-muted uppercase tracking-[0.16em]">Total a pagar</span>
                                                            <span className="text-xl font-semibold tracking-[-0.02em] text-ink">{formatCurrency(finalTotalCents)}</span>
                                                        </div>
                                                    </>
                                                ) : (
                                                    <div className="flex items-center justify-between px-1">
                                                        <span className="text-xs font-medium text-ink-muted uppercase tracking-[0.16em]">Total</span>
                                                        <span className="text-xl font-semibold tracking-[-0.02em] text-ink">{formatCurrency(subtotalCents)}</span>
                                                    </div>
                                                )}
                                            </div>
                                        )}

                                        <button
                                            type="submit"
                                            disabled={status === 'loading' || isLoadingTickets || (tickets.length > 0 && !selectedTicketId)}
                                            className="w-full py-4 mt-4 bg-ink text-paper font-medium text-sm rounded-full hover:opacity-90 transition-opacity disabled:opacity-60 flex items-center justify-center gap-2"
                                        >
                                            {status === 'loading' ? (
                                                <><Loader2 size={16} className="animate-spin" /> Processando...</>
                                            ) : isPaid ? (
                                                finalTotalCents === 0 ? 'Concluir Inscrição Gratuita' : 'Ir para o pagamento'
                                            ) : (
                                                'Confirmar Inscrição'
                                            )}
                                        </button>

                                        {event.terms_url && (
                                            <p className="text-[11px] text-center text-ink-muted">
                                                Ao continuar você concorda com os{' '}
                                                <a href={event.terms_url} target="_blank" rel="noreferrer" className="underline hover:text-ink">
                                                    termos do evento
                                                </a>.
                                            </p>
                                        )}
                                    </form>
                                )}
                            </div>
                        </div>
                    </motion.div>
                </>
            )}
        </AnimatePresence>
    );
};

export default EventRegistrationModal;
