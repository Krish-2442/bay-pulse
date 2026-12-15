import { skipToken, useQuery } from '@tanstack/react-query';
import { CircleExclamationPoint, LoaderCircle } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import type { KeyboardEvent } from 'react';

import { api } from '../../lib/apiClient';
import type { CarrierSummary } from './appointmentRules';

interface CarrierComboboxProps {
    selected: CarrierSummary | null;
    onSelect: (carrier: CarrierSummary | null) => void;
    error?: string;
}

// The API rejects shorter searches with 400, so the box never sends them
const MIN_SEARCH_LENGTH = 3;
// One request after typing pauses, not one per keystroke against the per-organization rate limit
const SEARCH_DEBOUNCE_MS = 300;

const INPUT_CLASSES =
    'h-9 w-full rounded-md border bg-input px-3 text-body text-ink-1 placeholder:text-placeholder';

export function CarrierCombobox({ selected, onSelect, error }: CarrierComboboxProps) {
    const inputId = useId();
    const listId = useId();
    const [text, setText] = useState(selected?.name ?? '');
    const [term, setTerm] = useState('');
    const [isOpen, setIsOpen] = useState(false);
    const [activeIndex, setActiveIndex] = useState(-1);
    const trimmed = text.trim();

    useEffect(() => {
        const timer = window.setTimeout(() => setTerm(trimmed), SEARCH_DEBOUNCE_MS);
        return () => window.clearTimeout(timer);
    }, [trimmed]);

    const searchQuery = useQuery({
        queryKey: ['carriers', term],
        queryFn:
            term.length >= MIN_SEARCH_LENGTH
                ? () => api.get('/api/v1/carriers', { query: { q: term } })
                : skipToken,
        staleTime: 60_000,
    });

    const options = searchQuery.data?.items ?? [];
    const isWaiting = term !== trimmed || searchQuery.isFetching;
    const activeOption = activeIndex >= 0 ? options[activeIndex] : undefined;

    function choose(carrier: CarrierSummary): void {
        onSelect(carrier);
        setText(carrier.name);
        setIsOpen(false);
        setActiveIndex(-1);
    }

    function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
        if (event.key === 'ArrowDown' && options.length > 0) {
            event.preventDefault();
            setIsOpen(true);
            setActiveIndex((index) => Math.min(index + 1, options.length - 1));
        } else if (event.key === 'ArrowUp' && options.length > 0) {
            event.preventDefault();
            setActiveIndex((index) => Math.max(index - 1, 0));
        } else if (event.key === 'Enter' && isOpen && activeOption !== undefined) {
            // Enter picks the highlighted carrier instead of submitting the walk-in form
            event.preventDefault();
            choose(activeOption);
        } else if (event.key === 'Escape' && isOpen) {
            // Close the list first; a second Escape reaches the dialog and closes it
            event.preventDefault();
            setIsOpen(false);
        }
    }

    // Exactly one state shows at a time: hint, searching, failure, no results, or the options
    let statusText: string | null = null;
    const isSearching = trimmed.length >= MIN_SEARCH_LENGTH && isWaiting && options.length === 0;

    if (trimmed.length < MIN_SEARCH_LENGTH) {
        statusText = 'Type at least 3 characters';
    } else if (isSearching) {
        statusText = 'Searching...';
    } else if (searchQuery.isError) {
        statusText = 'Search failed. Keep typing to try again.';
    } else if (options.length === 0) {
        statusText = 'No matching carriers';
    }

    const borderClass =
        error === undefined
            ? 'border-line-input hover:border-line-input-hover focus-visible:border-focus'
            : 'border-line-error';

    return (
        <div className="flex flex-col gap-1.5">
            <label htmlFor={inputId} className="text-body font-medium text-ink-1">
                Carrier
            </label>
            <div className="relative">
                <input
                    id={inputId}
                    type="text"
                    role="combobox"
                    autoComplete="off"
                    placeholder="Search by name"
                    aria-expanded={isOpen}
                    aria-controls={listId}
                    aria-autocomplete="list"
                    aria-invalid={error !== undefined}
                    aria-activedescendant={
                        activeOption === undefined ? undefined : `${listId}-${activeOption.id}`
                    }
                    value={text}
                    onChange={(event) => {
                        setText(event.target.value);
                        setIsOpen(true);
                        setActiveIndex(-1);

                        // Editing the name drops the earlier choice, so a stale id is never sent
                        if (selected !== null) {
                            onSelect(null);
                        }
                    }}
                    onFocus={() => setIsOpen(true)}
                    onBlur={() => setIsOpen(false)}
                    onKeyDown={handleKeyDown}
                    className={`${INPUT_CLASSES} ${borderClass}`}
                />
                {isOpen && (
                    <div className="absolute inset-x-0 top-full z-30 mt-1 rounded-lg border border-line bg-elevated p-1 shadow-md">
                        {statusText !== null ? (
                            <p className="flex h-8 items-center gap-2 px-2.5 text-meta text-ink-3">
                                {isSearching && (
                                    <LoaderCircle
                                        className="size-3.5 motion-safe:animate-spin"
                                        aria-hidden="true"
                                    />
                                )}
                                {statusText}
                            </p>
                        ) : (
                            <ul id={listId} role="listbox" className="max-h-56 overflow-y-auto">
                                {options.map((carrier, index) => {
                                    const isActive = index === activeIndex;

                                    return (
                                        <li
                                            key={carrier.id}
                                            id={`${listId}-${carrier.id}`}
                                            role="option"
                                            aria-selected={isActive}
                                            // mousedown would blur the input and close the list before the click lands
                                            onMouseDown={(event) => event.preventDefault()}
                                            onClick={() => choose(carrier)}
                                            className={`flex h-8 cursor-pointer items-center rounded-md px-2.5 text-body text-ink-1 ${isActive ? 'bg-selected' : 'hover:bg-hover'}`}
                                        >
                                            {carrier.name}
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                    </div>
                )}
            </div>
            {error !== undefined && (
                <p className="flex gap-1 text-meta text-error">
                    <CircleExclamationPoint className="mt-0.5 size-3.5 shrink-0" />
                    {error}
                </p>
            )}
        </div>
    );
}
