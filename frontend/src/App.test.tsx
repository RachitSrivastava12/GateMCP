import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import App from './App';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('App backend health', () => {
  it('shows a healthy backend', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(jsonResponse({ status: 'ok', timestamp: '2026-01-01T00:00:00.000Z' }));

    render(<App />);

    expect(await screen.findByText('Healthy')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith('http://localhost:4000/health', expect.any(Object));
  });

  it('reports an unreachable backend', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
    render(<App />);
    expect(await screen.findByText('Backend is unreachable')).toBeInTheDocument();
  });

  it('reports HTTP failures and unexpected payloads', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResponse({}, 503));
    render(<App />);
    expect(await screen.findByText('Health check failed with HTTP 503')).toBeInTheDocument();
  });

  it('rejects malformed health responses', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ status: 'maybe' }));
    render(<App />);
    expect(
      await screen.findByText('Backend returned an unexpected health response'),
    ).toBeInTheDocument();
  });

  it('rechecks when the button is pressed', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(jsonResponse({ status: 'ok', timestamp: '2026-01-01T00:00:00.000Z' }));

    render(<App />);
    await screen.findByText('Backend is unreachable');

    fireEvent.click(screen.getByRole('button', { name: 'Recheck' }));

    expect(await screen.findByText('Healthy')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
