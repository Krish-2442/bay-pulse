import { v7 as uuidv7 } from 'uuid';

// Time-ordered UUIDv7 keeps new primary keys at the right edge of B-tree indexes.
export const newId = (): string => uuidv7();
