import { describe, it, expect, beforeEach, vi } from 'vitest';
import prisma from '../../src/lib/prisma.js';
import contactHandler from '../../src/server/contact.js';
import { limiter } from '../../src/lib/rateLimit.js';

const mockSend = vi.fn().mockResolvedValue({ id: 'mock-email-id' });

vi.mock('resend', () => ({
  Resend: class {
    emails = {
      send: (...args: any[]) => mockSend(...args),
    };
  },
}));

// Helper to mock Express/Vercel res object
function createMockRes() {
  const res: any = {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(key: string, val: string) {
      res.headers[key.toLowerCase()] = val;
      return res;
    },
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(data: any) {
      res.body = data;
      return res;
    },
    end(data?: any) {
      if (data) {
        try {
          res.body = JSON.parse(data);
        } catch {
          res.body = data;
        }
      }
      return res;
    },
  };
  return res;
}

describe('Contact API Handler (/api/contact)', () => {
  beforeEach(() => {
    limiter.reset();
    vi.restoreAllMocks();

    // Mock prisma methods to succeed by default
    if (prisma) {
      vi.spyOn(prisma, '$transaction').mockResolvedValue([{ id: 1 }, { id: 1 }] as any);
      vi.spyOn(prisma.contactSubmission, 'create').mockResolvedValue({ id: 1 } as any);
      vi.spyOn(prisma.subscriber, 'upsert').mockResolvedValue({ id: 1 } as any);
    }
  });

  it('rejects non-POST HTTP methods with 405', async () => {
    const req = { method: 'GET' };
    const res = createMockRes();

    await contactHandler(req, res);
    expect(res.statusCode).toBe(405);
    expect(res.headers['allow']).toBe('POST');
    expect(res.body).toEqual({ error: 'Method not allowed' });
  });

  it('returns 400 when required fields are missing', async () => {
    const req = {
      method: 'POST',
      body: { name: '', email: 'not-valid' },
    };
    const res = createMockRes();

    await contactHandler(req, res);
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toBeDefined();
    expect(res.body.fieldErrors).toBeDefined();
  });

  it('returns 429 when rate limit is exceeded', async () => {
    const req = {
      method: 'POST',
      headers: { 'x-real-ip': '8.8.8.8' },
      body: {
        name: 'Jane Doe',
        email: 'jane@example.com',
        subject: 'general-enquiry',
        message: 'This is a valid enquiry message for unstitch studio.',
      },
    };

    // Fire 5 valid requests
    for (let i = 0; i < 5; i++) {
      const res = createMockRes();
      await contactHandler(req, res);
      expect(res.statusCode).toBe(200);
    }

    // 6th request from same IP should get 429
    const res = createMockRes();
    await contactHandler(req, res);
    expect(res.statusCode).toBe(429);
    expect(res.body.error).toContain('Too many requests');
    expect(res.headers['retry-after']).toBeDefined();
  });

  it('silently absorbs bot requests when honeypot _gotcha is filled', async () => {
    const req = {
      method: 'POST',
      headers: { 'x-real-ip': '1.1.1.1' },
      body: {
        name: 'Spam Bot',
        email: 'spammer@bot.org',
        subject: 'general-enquiry',
        message: 'Buy cheap watches here now now now',
        _gotcha: 'http://spam-link.com',
      },
    };
    const res = createMockRes();

    await contactHandler(req, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it('successfully processes valid contact submission', async () => {
    const req = {
      method: 'POST',
      headers: { 'x-real-ip': '192.168.1.50' },
      body: {
        name: 'Taylor Swift',
        email: 'taylor@example.com',
        countryCode: '+61',
        phoneNumber: '0412345678',
        subject: 'school-workshop-enquiry',
        message: 'We would love to arrange a textile upcycling workshop.',
        marketingOptIn: true,
        details: { schoolName: 'Melbourne Grammar' },
      },
    };
    const res = createMockRes();

    process.env.RESEND_API_KEY = 'test-resend-key';
    await contactHandler(req, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(mockSend.mock.calls[0][0].from).toContain('hello@unstitchx.com');
    delete process.env.RESEND_API_KEY;
  });

  it('returns 500 when database persistence fails', async () => {
    if (prisma) {
      vi.spyOn(prisma, '$transaction').mockRejectedValueOnce(new Error('DB connection lost'));
      vi.spyOn(prisma.contactSubmission, 'create').mockRejectedValueOnce(new Error('DB connection lost'));
    }

    const req = {
      method: 'POST',
      headers: { 'x-real-ip': '192.168.1.99' },
      body: {
        name: 'Alex Johnson',
        email: 'alex@example.com',
        subject: 'general-enquiry',
        message: 'Testing database error recovery response.',
      },
    };
    const res = createMockRes();

    await contactHandler(req, res);
    expect(res.statusCode).toBe(500);
    expect(res.body.error).toContain('issue saving your message');
  });
  it('emails hello@ a readable school enquiry with the multiselect tracks, escaped', async () => {
    const req = {
      method: 'POST',
      headers: { 'x-real-ip': '192.168.1.77' },
      body: {
        name: 'Sam <b>Teacher</b>',
        email: 'sam@school.vic.edu.au',
        subject: 'school-workshop-enquiry',
        message: 'We would like a proposal for Year 9 Design and Technology.',
        details: {
          schoolName: 'Melbourne Grammar',
          studentCount: '24',
          budget: '$1,000 – $2,000',
          tracks: ['Value & Identity: Textile Animation', 'STEAM: Tactile STEAM & Geometry'],
          hearAbout: 'Social media',
          accessibilityNeeds: 'One student uses a wheelchair.',
          classroomKit: ['Interested in the Classroom Kit (in development)'],
        },
      },
    };
    const res = createMockRes();

    process.env.RESEND_API_KEY = 'test-resend-key';
    await contactHandler(req, res);
    expect(res.statusCode).toBe(200);

    const sent = mockSend.mock.calls[mockSend.mock.calls.length - 1][0];
    expect(sent.to).toBe('hello@unstitchx.com');
    expect(sent.replyTo).toBe('sam@school.vic.edu.au');
    expect(sent.subject).toBe('New enquiry — School Workshop — Melbourne Grammar');
    expect(sent.text).toContain('Theme / track: Value & Identity: Textile Animation, STEAM: Tactile STEAM & Geometry');
    expect(sent.text).toContain('Heard about Unstitch via: Social media');
    expect(sent.text).toContain('Accessibility needs: One student uses a wheelchair.');
    expect(sent.text).toContain('Classroom Kit: Interested in the Classroom Kit (in development)');
    expect(sent.html).toContain('STEAM: Tactile STEAM &amp; Geometry');
    expect(sent.html).not.toContain('<b>Teacher</b>');
    delete process.env.RESEND_API_KEY;
  });

  it('accepts the Classroom Kit subject and names the school in the email', async () => {
    const req = {
      method: 'POST',
      headers: { 'x-real-ip': '192.168.1.78' },
      body: {
        name: 'Alex Teacher',
        email: 'alex@school.vic.edu.au',
        subject: 'classroom-kit-interest',
        message: "We'd like to register our school's interest in the Classroom Kit.",
        details: { schoolName: 'Test College', tileNetwork: ['Would like to join the school tile network'] },
      },
    };
    const res = createMockRes();

    process.env.RESEND_API_KEY = 'test-resend-key';
    await contactHandler(req, res);
    expect(res.statusCode).toBe(200);

    const sent = mockSend.mock.calls[mockSend.mock.calls.length - 1][0];
    expect(sent.text).toContain('School tile network: Would like to join the school tile network');
    expect(sent.subject).toBe('New enquiry — Classroom Kit Interest — Test College');
    expect(sent.text).toContain('Organisation / school: Test College');
    delete process.env.RESEND_API_KEY;
  });
});
