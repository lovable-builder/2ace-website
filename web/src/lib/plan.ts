// What a customer's plan looks like. An admin sets it (a managed service with an optional note); there is no self-service plan builder.
export type Pkgs = { imp?: boolean };
export type PlanConfig = { pallets?: number; shelfM3?: number; pkgs?: Pkgs; storeOn?: boolean; domain?: string; tt?: string; meta?: string; marketOn?: boolean; service?: string; note?: string };
