/**
 * Synthetic customer records for the demo. Every name, company and email is
 * invented (emails use the reserved example.com domain). Data lives in memory
 * and resets when the server restarts.
 */

export const PLANS = ['free', 'pro', 'enterprise'] as const;
export const STATUSES = ['active', 'trial', 'churned'] as const;

export type Plan = (typeof PLANS)[number];
export type CustomerStatus = (typeof STATUSES)[number];

export interface Customer {
  id: string;
  name: string;
  email: string;
  company: string;
  plan: Plan;
  status: CustomerStatus;
  monthlySpendUsd: number;
  createdAt: string;
}

const SEED: readonly Customer[] = [
  ['Ada Moreno', 'Lumen Freight', 'enterprise', 'active', 4200, '2025-01-14'],
  ['Ben Okafor', 'Quietpine Studio', 'pro', 'active', 390, '2025-02-03'],
  ['Chloé Lindqvist', 'Northwind Bakery', 'free', 'trial', 0, '2025-03-21'],
  ['Dev Raman', 'Orbital Tea Co.', 'pro', 'active', 420, '2025-04-09'],
  ['Elena Petrova', 'Saltmarsh Robotics', 'enterprise', 'active', 6100, '2025-05-30'],
  ['Farid Haddad', 'Copperleaf Legal', 'pro', 'churned', 0, '2025-06-12'],
  ['Grace Liu', 'Bluefin Analytics', 'enterprise', 'active', 5300, '2025-07-01'],
  ['Hugo Bastien', 'Paper Crane Books', 'free', 'active', 0, '2025-08-18'],
  ['Imani Clarke', 'Driftwood Clinics', 'pro', 'trial', 0, '2025-09-05'],
  ['Jonas Weber', 'Kestrel Mobility', 'pro', 'active', 510, '2025-10-27'],
].map(([name, company, plan, status, spend, created], index) => ({
  id: `cus_${String(index + 1).padStart(3, '0')}`,
  name: name as string,
  email: `${(name as string)
    .split(' ')[0]
    ?.toLowerCase()
    .normalize('NFD')
    .replace(/[^a-z]/g, '')}@example.com`,
  company: company as string,
  plan: plan as Plan,
  status: status as CustomerStatus,
  monthlySpendUsd: spend as number,
  createdAt: `${created as string}T09:00:00.000Z`,
}));

export class CustomerNotFound extends Error {
  override readonly name = 'CustomerNotFound';
  readonly id: string;
  constructor(id: string) {
    super(`Customer ${id} not found`);
    this.id = id;
  }
}

export interface CustomerUpdate {
  name?: string | undefined;
  email?: string | undefined;
  plan?: Plan | undefined;
  status?: CustomerStatus | undefined;
}

/** An in-memory customer store, seeded with the synthetic records above. */
export class CustomerStore {
  #customers = new Map<string, Customer>();

  constructor() {
    this.reset();
  }

  reset(): void {
    this.#customers = new Map(SEED.map((c) => [c.id, { ...c }]));
  }

  list(filter: { status?: CustomerStatus | undefined; plan?: Plan | undefined; limit?: number }) {
    const matches = [...this.#customers.values()].filter(
      (c) =>
        (filter.status === undefined || c.status === filter.status) &&
        (filter.plan === undefined || c.plan === filter.plan),
    );
    return {
      total: matches.length,
      customers: matches.slice(0, filter.limit ?? 25).map((c) => ({
        id: c.id,
        name: c.name,
        company: c.company,
        plan: c.plan,
        status: c.status,
      })),
    };
  }

  get(id: string): Customer {
    const customer = this.#customers.get(id);
    if (!customer) throw new CustomerNotFound(id);
    return { ...customer };
  }

  update(id: string, changes: CustomerUpdate): Customer {
    const customer = this.#customers.get(id);
    if (!customer) throw new CustomerNotFound(id);
    for (const key of ['name', 'email', 'plan', 'status'] as const) {
      const value = changes[key];
      if (value !== undefined) Object.assign(customer, { [key]: value });
    }
    return { ...customer };
  }

  delete(id: string): Customer {
    const customer = this.#customers.get(id);
    if (!customer) throw new CustomerNotFound(id);
    this.#customers.delete(id);
    return customer;
  }

  export(format: 'csv' | 'json'): string {
    const all = [...this.#customers.values()];
    if (format === 'json') return JSON.stringify(all, null, 2);
    const columns = [
      'id',
      'name',
      'email',
      'company',
      'plan',
      'status',
      'monthlySpendUsd',
      'createdAt',
    ] as const;
    const cell = (value: string | number) => {
      const text = String(value);
      return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    return [columns.join(','), ...all.map((c) => columns.map((k) => cell(c[k])).join(','))].join(
      '\n',
    );
  }
}
