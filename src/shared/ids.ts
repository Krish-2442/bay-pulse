import { v7 as uuidv7 } from 'uuid';

// UUIDv7 is time-ordered and monotonic within a process: new keys land at the right edge of
// B-tree indexes, and rows written in one process sort by id in the order they were created
export const newId = (): string => uuidv7();
