import { useMutation, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Lock } from 'lucide-react';
import { useState } from 'react';
import type { FormEvent, ReactNode } from 'react';

import { Badge } from '../../components/Badge';
import { Button } from '../../components/Button';
import { CopyableCode } from '../../components/CopyableCode';
import { ApiErrorAlert, FormAlert } from '../../components/FormAlert';
import { Modal } from '../../components/Modal';
import { TextField } from '../../components/TextField';
import { api, fieldError } from '../../lib/apiClient';
import { billingKeys } from './billingQueries';
import type { Subscription, WebhookEndpointSecret } from './billingQueries';

interface WebhookEndpointPanelProps {
    subscription: Subscription;
    onUpgrade: () => void;
}

type PendingConfirm = 'rotate' | 'remove' | null;

const URL_PATTERN = /^https?:\/\/\S+$/i;

function ProFeatureGate({ onUpgrade }: { onUpgrade: () => void }) {
    return (
        <div className="flex gap-3 rounded-lg border border-line bg-sunken p-4">
            <Lock className="mt-0.5 size-4 shrink-0 text-accent-ink" aria-hidden="true" />
            <div className="flex flex-col items-start gap-1">
                <p className="text-body font-semibold text-ink-1">
                    Outbound webhooks are a Pro feature
                </p>
                <p className="text-body text-ink-2">
                    The Free plan sends no webhooks. Pro posts a signed HTTPS request to your own
                    system for every booking, check-in, departure and captured payment.
                </p>
                <Button className="mt-2" onClick={onUpgrade}>
                    Upgrade to Pro
                </Button>
            </div>
        </div>
    );
}

// Shown exactly once, straight from the PUT answer; it is never stored in the query cache
function OneTimeSecret({ secret, onDone }: { secret: WebhookEndpointSecret; onDone: () => void }) {
    return (
        <div className="flex flex-col items-start gap-3">
            <FormAlert tone="warning" title="Shown once. Save it now.">
                Copy this signing secret into your receiver. BayPulse never shows it again; if it is
                lost, rotate it.
            </FormAlert>
            <CopyableCode value={secret.secret} label="signing secret" />
            <Button variant="secondary" onClick={onDone}>
                I saved it
            </Button>
        </div>
    );
}

export function WebhookEndpointPanel({ subscription, onUpgrade }: WebhookEndpointPanelProps) {
    const queryClient = useQueryClient();
    const endpoint = subscription.webhookEndpoint;
    const isPro = subscription.features.outboundWebhooks;
    const [url, setUrl] = useState(endpoint?.url ?? '');
    const [localError, setLocalError] = useState<string | undefined>(undefined);
    const [secret, setSecret] = useState<WebhookEndpointSecret | null>(null);
    const [confirm, setConfirm] = useState<PendingConfirm>(null);

    const save = useMutation({
        mutationFn: (targetUrl: string) =>
            api.put('/api/v1/webhook-endpoint', { body: { url: targetUrl } }),
        onSuccess: (saved) => {
            setSecret(saved);
            setUrl(saved.url);
            setConfirm(null);
            void queryClient.invalidateQueries({ queryKey: billingKeys.subscription });
        },
        // A 402 here means Pro lapsed while the page was open; re-read the plan
        onError: () => void queryClient.invalidateQueries({ queryKey: billingKeys.subscription }),
    });

    const remove = useMutation({
        mutationFn: () => api.delete('/api/v1/webhook-endpoint'),
        onSuccess: () => {
            setSecret(null);
            setUrl('');
            setConfirm(null);
            void queryClient.invalidateQueries({ queryKey: billingKeys.subscription });
        },
    });

    function handleSubmit(event: FormEvent<HTMLFormElement>): void {
        event.preventDefault();
        const trimmed = url.trim();

        if (!URL_PATTERN.test(trimmed)) {
            setLocalError('Enter the full address, starting with https://');
            return;
        }

        setLocalError(undefined);
        save.mutate(trimmed);
    }

    let body: ReactNode;

    if (!isPro) {
        body = (
            <div className="flex flex-col gap-4">
                {endpoint !== null && (
                    <FormAlert tone="info" title="Deliveries are paused until Pro is renewed">
                        Saved endpoint <span className="font-mono break-all">{endpoint.url}</span>{' '}
                        is kept and starts receiving events again as soon as Pro is active.
                    </FormAlert>
                )}
                <ProFeatureGate onUpgrade={onUpgrade} />
            </div>
        );
    } else {
        body = (
            <div className="flex flex-col gap-5">
                {endpoint !== null && (
                    <div className="flex flex-col gap-3 rounded-md border border-line bg-sunken px-3 py-2.5">
                        <div className="flex flex-wrap items-center gap-2">
                            <span className="text-meta text-ink-3">Current endpoint</span>
                            {endpoint.hasSecret && (
                                <Badge tone="success" icon={<KeyRound className="size-3.5" />}>
                                    Signing secret stored
                                </Badge>
                            )}
                        </div>
                        <p className="font-mono text-meta break-all text-ink-1">{endpoint.url}</p>
                        <div className="flex flex-wrap gap-2">
                            <Button variant="secondary" onClick={() => setConfirm('rotate')}>
                                Rotate secret
                            </Button>
                            <Button variant="ghost" onClick={() => setConfirm('remove')}>
                                Remove endpoint
                            </Button>
                        </div>
                    </div>
                )}

                {secret !== null && (
                    <OneTimeSecret secret={secret} onDone={() => setSecret(null)} />
                )}

                <form
                    noValidate
                    onSubmit={handleSubmit}
                    className="flex flex-col gap-3 sm:max-w-xl"
                >
                    <TextField
                        label={endpoint === null ? 'Endpoint URL' : 'Change endpoint URL'}
                        type="url"
                        inputMode="url"
                        autoComplete="off"
                        placeholder="https://tms.example.com/hooks/baypulse"
                        inputClassName="font-mono"
                        value={url}
                        onChange={(event) => setUrl(event.target.value)}
                        error={localError ?? fieldError(save.error, 'url')}
                        hint="HTTPS is required in production. Private and cloud metadata addresses are refused. Every save issues a new signing secret."
                    />
                    <Button type="submit" className="self-start" isLoading={save.isPending}>
                        {endpoint === null ? 'Save endpoint' : 'Save and rotate secret'}
                    </Button>
                </form>
                {fieldError(save.error, 'url') === undefined && (
                    <ApiErrorAlert error={save.error} />
                )}
            </div>
        );
    }

    return (
        <section className="rounded-lg border border-line bg-surface shadow-sm">
            <div className="border-b border-line px-4 py-3">
                <h2 className="text-title font-semibold">Outbound webhook</h2>
                <p className="mt-0.5 text-meta text-ink-2">
                    BayPulse signs every delivery with HMAC-SHA256 in the X-BayPulse-Signature
                    header.
                </p>
            </div>
            <div className="p-5">{body}</div>

            {confirm === 'rotate' && endpoint !== null && (
                <Modal
                    title="Rotate signing secret"
                    size="confirm"
                    canDismiss={!save.isPending}
                    onClose={() => setConfirm(null)}
                    footer={
                        <>
                            <Button
                                variant="secondary"
                                disabled={save.isPending}
                                onClick={() => setConfirm(null)}
                            >
                                Cancel
                            </Button>
                            <Button
                                isLoading={save.isPending}
                                onClick={() => save.mutate(endpoint.url)}
                            >
                                Rotate secret
                            </Button>
                        </>
                    }
                >
                    <div className="flex flex-col gap-3">
                        <p className="text-body text-ink-2">
                            The current secret stops working immediately. Update your receiver with
                            the new one, which is shown once.
                        </p>
                        <ApiErrorAlert error={save.error} />
                    </div>
                </Modal>
            )}

            {confirm === 'remove' && (
                <Modal
                    title="Remove webhook endpoint"
                    size="confirm"
                    canDismiss={!remove.isPending}
                    onClose={() => setConfirm(null)}
                    footer={
                        <>
                            <Button
                                variant="secondary"
                                disabled={remove.isPending}
                                onClick={() => setConfirm(null)}
                            >
                                Cancel
                            </Button>
                            <Button
                                variant="danger"
                                isLoading={remove.isPending}
                                onClick={() => remove.mutate()}
                            >
                                Remove endpoint
                            </Button>
                        </>
                    }
                >
                    <div className="flex flex-col gap-3">
                        <p className="text-body text-ink-2">
                            BayPulse stops sending events and deletes the stored secret. You can add
                            an endpoint again at any time.
                        </p>
                        <ApiErrorAlert error={remove.error} />
                    </div>
                </Modal>
            )}
        </section>
    );
}
