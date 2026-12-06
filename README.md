# 21X — The Code Arena

A web-based coding competition platform developed for the **ACM Student Chapter, Global Academy of Technology, Bengaluru**.

21X Code Arena provides students with an interactive environment to solve programming challenges, execute code, submit solutions, track results, and compete through a leaderboard. Organizers can manage participants, challenges, test cases, competition schedules, and results through an administrative dashboard.

## Overview

The platform combines a React-based frontend, Supabase backend services, the Monaco code editor, and a self-hosted Piston execution engine.

**Key highlights**
- Email-based student sign-in using Supabase Auth.
- Administrator authentication with password and authenticator-based MFA.
- Scheduled and manual challenge unlocking.
- In-browser code editing and execution.
- Automated test-case evaluation and verdict generation.
- Configurable scoring, timers, and leaderboards.
- Administrative tools for managing the competition.

## Features

### Student experience
- Sign in using a registered participant email.
- View available programming challenges.
- Solve problems using the Monaco editor.
- Switch between supported programming languages.
- Execute code with custom input.
- Submit solutions for automated evaluation.
- View submission history and verdicts.
- Track scores and leaderboard rankings.
- Access the competition rule book.

### Administrator dashboard
- Manage competition settings and schedules.
- Create and manage challenges.
- Configure test cases, including hidden test cases.
- Import questions through CSV/JSON.
- Manage participants and their accounts.
- Enable or disable supported programming languages.
- Monitor submissions and competition activity.
- Manage sponsors and upload sponsor logos.
- Export competition results.

### Automated code judging
- Execute submitted programs through a self-hosted Piston engine.
- Support for C, C++, Java, and Python.
- Evaluate solutions against configured test cases.
- Return verdicts such as Accepted, Wrong Answer, Runtime Error, and Time Limit Exceeded.
- Apply execution limits and fail-fast evaluation.

### Scoring and competition rules
- Configurable penalty for incorrect attempts (default: 5 points).
- Score cannot fall below zero.
- Per-student timers and challenge scheduling.
- Leaderboard ranking based on configured scoring and tie-breaking rules.
- Daily execution and submission limits.

Refer to [SCORING_AND_RULES.md](docs/SCORING_AND_RULES.md) for the detailed rules.

## Technology Stack

| Layer | Technologies |
|---|---|
| Frontend | React, TypeScript, Vite |
| Styling | Tailwind CSS |
| Code editor | Monaco Editor |
| Backend | Supabase |
| Database | PostgreSQL |
| Authentication | Supabase Auth |
| Serverless APIs | Supabase Edge Functions |
| Code execution | Piston |
| Reverse proxy | Caddy |
| Infrastructure | Docker, Azure VM |
| Testing | Node.js built-in test runner |

## System Architecture

```mermaid
flowchart TD
    A[Student / Administrator] --> B[React Frontend]
    B --> C[Supabase Authentication]
    B --> D[Supabase Database]
    B --> E[Supabase Edge Functions]
    E --> F[Authentication and Authorization]
    E --> G[Scoring and Evaluation]
    G --> H[Caddy HTTPS Proxy]
    H --> I[Self-hosted Piston Engine]
    I --> G
    G --> D
    D --> B
```

### Code submission workflow

1. A student selects a challenge and writes code in the Monaco editor.
2. The frontend sends a run or submission request to the appropriate Edge Function.
3. The backend validates the request and applies execution limits.
4. The judging service forwards the code to the Piston execution engine.
5. The output is evaluated against the configured test cases.
6. The verdict and scoring information are stored and made available to the student.

## Supported Languages

| Language | Execution configuration |
|---|---|
| C | C compiler |
| C++ | C++ compiler |
| Java | `Main` class |
| Python | Python 3 |

## Project Structure

```text
21x-code-arena/
├── .github/
│   └── workflows/          # Automated backup workflow
├── docs/
│   ├── DEPLOY.md            # Deployment guide
│   ├── OPERATIONS.md        # Operational procedures
│   └── SCORING_AND_RULES.md # Competition rules
├── infra/
│   └── piston/              # Local and Azure judge infrastructure
├── scripts/                 # Setup and verification scripts
├── src/
│   ├── components/          # Reusable UI components
│   ├── lib/                 # Application logic and API clients
│   └── pages/
│       ├── admin/           # Administrator pages
│       └── student/         # Student pages
├── supabase/
│   ├── functions/           # Edge Functions and shared logic
│   ├── migrations/          # Database migrations (0001–0011)
│   └── checks/              # SQL verification scripts
├── tests/                   # Automated tests
├── .env.example
├── package.json
└── README.md
```

## Getting Started

### Prerequisites

- Node.js 22.6 or later.
- npm.
- A Supabase project for backend configuration.
- Docker for running the self-hosted judging infrastructure.
- An appropriately configured Piston server for live code execution.

### 1. Clone the repository

```bash
git clone https://github.com/hemanthsom07-sketch/21x-code-arena.git
cd 21x-code-arena
```

### 2. Install dependencies

```bash
npm install
```

### 3. Configure environment variables

Create your local environment file:

```bash
cp .env.example .env
```

Configure the required frontend variables:

```env
VITE_SUPABASE_URL=your_supabase_project_url
VITE_SUPABASE_ANON_KEY=your_supabase_anon_key
```

An optional Turnstile site key may also be configured if CAPTCHA verification is enabled.

Never place service-role keys, database passwords, judge tokens, or other server-side secrets in frontend environment variables.

### 4. Start the development server

```bash
npm run dev
```

Open the local URL printed by Vite, usually:

```text
http://localhost:5173
```

## Supabase Setup

The application uses Supabase for PostgreSQL, authentication, and Edge Functions.

1. Create a Supabase project.
2. Apply migrations `0001` through `0011` in numerical order.
3. Configure the required authentication and email settings.
4. Configure the Edge Function secrets.
5. Deploy the required Edge Functions.
6. Run the SQL verification scripts provided in `supabase/checks/`.

Student access is based on registered participant email addresses. Administrator accounts use password authentication and authenticator-based MFA.

For the complete setup procedure, see [docs/DEPLOY.md](docs/DEPLOY.md).

## Code Execution Infrastructure

The platform uses a self-hosted Piston engine rather than relying on a third-party code-execution API.

The deployment architecture uses:

- Piston for program execution.
- Docker for infrastructure management.
- Caddy as an HTTPS reverse proxy and token-protected gateway.
- An Azure VM to host the judging service.
- Supabase Edge Functions to validate and coordinate execution requests.

The Piston service should not be exposed directly to the public internet. External execution requests should pass through the configured protected proxy.

See [docs/DEPLOY.md](docs/DEPLOY.md) for infrastructure setup and verification instructions.

## Testing and Build

Run the TypeScript type check:

```bash
npm run typecheck
```

Create a production build:

```bash
npm run build
```

Run the automated test suite:

```bash
npm test
```

Additional judge verification:

```bash
npm run verify:judge
```

The judge verification command requires a reachable, correctly configured Piston service. Some execution tests use local compilers and Python, so the corresponding toolchains must be installed.

A successful frontend build does not by itself verify the live Supabase backend, Piston infrastructure, or production deployment.

## Security

Security measures implemented in the platform include:

- Supabase Row Level Security (RLS).
- Least-privilege database permissions.
- Role-based access control.
- Administrator MFA.
- Protected Edge Function endpoints.
- Rate limiting and daily usage limits.
- Source-code size restrictions.
- CORS restrictions and security headers.
- Restricted access to hidden test cases.
- Token-protected judging proxy.

**Important:** Never commit `.env` files, Supabase service-role keys, database credentials, or judge authentication tokens.

## Deployment and Operations

Detailed deployment and maintenance instructions are maintained separately:

- [Deployment Guide](docs/DEPLOY.md)
- [Operations Guide](docs/OPERATIONS.md)
- [Scoring and Competition Rules](docs/SCORING_AND_RULES.md)

Production infrastructure should be independently verified using the documented checks before being considered ready for an event.

## Project Information

**Project:** 21X — The Code Arena
**Organization:** ACM Student Chapter
**Institution:** Global Academy of Technology, Bengaluru
**Category:** Web Development / Competitive Programming Platform

Developed as a platform to support programming competitions through automated judging, centralized competition management, and an interactive coding experience.