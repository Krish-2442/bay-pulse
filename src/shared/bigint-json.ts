declare global {
    interface BigInt {
        toJSON(): number | string;
    }
}

const MIN_SAFE = BigInt(Number.MIN_SAFE_INTEGER);
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

// Beyond the safe range a JSON number silently loses precision, so those values become strings.
BigInt.prototype.toJSON = function (this: bigint): number | string {
    return this >= MIN_SAFE && this <= MAX_SAFE ? Number(this) : this.toString();
};

export {};
