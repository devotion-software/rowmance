vi.mock('@tauri-apps/plugin-dialog', () => ({ save: vi.fn(), open: vi.fn() }));
vi.mock('@tauri-apps/plugin-fs', () => ({ writeTextFile: vi.fn(), readTextFile: vi.fn() }));

import { buildDashboardExport, parseDashboardImport } from './dashboard-io';
import type { ConnectionProfile, Dashboard, DashboardWidget } from '$lib/types';

const profile = {
  id: 'conn-1',
  name: 'Local PG',
  dbType: 'postgres',
  host: 'localhost',
  port: 5432,
  database: 'testdb',
  username: 'postgres',
} as ConnectionProfile;

function widget(overrides: Partial<DashboardWidget> = {}): DashboardWidget {
  return {
    id: 'w1',
    title: 'Orders',
    w: 6,
    h: 3,
    x: 1,
    y: 1,
    connectionId: 'conn-1',
    database: null,
    sql: 'SELECT COUNT(*) FROM orders',
    displayType: 'count',
    ...overrides,
  };
}

function dashboard(widgets: DashboardWidget[]): Dashboard {
  return {
    id: 'd1',
    name: 'Ops',
    icon: '<svg/>',
    color: null,
    pinned: false,
    pinnedOrder: null,
    widgets,
    variables: [],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    lastViewedAt: null,
  } as Dashboard;
}

function roundTrip(widgets: DashboardWidget[]) {
  const file = buildDashboardExport(dashboard(widgets), (id) =>
    id === profile.id ? profile : undefined,
  );
  return parseDashboardImport(JSON.stringify(file), [profile]);
}

describe('dashboard export/import', () => {
  it('round-trips a widget poll interval', () => {
    const imported = roundTrip([widget({ pollIntervalMs: 30_000 })]);
    expect(imported.widgets[0].pollIntervalMs).toBe(30_000);
    expect(imported.widgets[0].connectionId).toBe('conn-1');
  });

  it('leaves widgets without a poll interval unchanged', () => {
    const imported = roundTrip([widget()]);
    expect(imported.widgets[0]).not.toHaveProperty('pollIntervalMs');
    expect(imported.widgets[0].sql).toBe('SELECT COUNT(*) FROM orders');
  });

  it('drops a null poll interval', () => {
    const imported = roundTrip([widget({ pollIntervalMs: null })]);
    expect(imported.widgets[0]).not.toHaveProperty('pollIntervalMs');
  });

  it('sanitises invalid or out-of-range poll intervals from imported files', () => {
    const file = buildDashboardExport(
      dashboard([widget({ id: 'a' }), widget({ id: 'b' }), widget({ id: 'c' })]),
      () => profile,
    );
    const raw = JSON.parse(JSON.stringify(file));
    raw.dashboard.widgets[0].pollIntervalMs = 'often';
    raw.dashboard.widgets[1].pollIntervalMs = -5;
    raw.dashboard.widgets[2].pollIntervalMs = 1;
    const imported = parseDashboardImport(JSON.stringify(raw), [profile]);
    expect(imported.widgets[0]).not.toHaveProperty('pollIntervalMs');
    expect(imported.widgets[1]).not.toHaveProperty('pollIntervalMs');
    expect(imported.widgets[2].pollIntervalMs).toBe(1000);
  });

  it('still imports files exported before poll intervals existed', () => {
    const legacy = {
      version: 1,
      exportedAt: '2025-01-01T00:00:00Z',
      dashboard: {
        name: 'Old',
        icon: '<svg/>',
        widgets: [
          {
            id: 'w1',
            title: 'Count',
            w: 4,
            h: 2,
            x: 1,
            y: 1,
            database: null,
            sql: 'SELECT 1',
            displayType: 'count',
            connectionKey: 'postgres:localhost:5432:testdb',
          },
        ],
        variables: [],
      },
      connections: {
        'postgres:localhost:5432:testdb': {
          originalId: 'old-id',
          fingerprint: 'postgres:localhost:5432:testdb',
          name: 'PG',
          dbType: 'postgres',
          host: 'localhost',
          port: 5432,
          database: 'testdb',
          username: 'postgres',
        },
      },
    };
    const imported = parseDashboardImport(JSON.stringify(legacy), [profile]);
    expect(imported.widgets).toHaveLength(1);
    expect(imported.widgets[0].connectionId).toBe('conn-1');
    expect(imported.widgets[0]).not.toHaveProperty('pollIntervalMs');
  });
});
