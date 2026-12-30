# TheFinch multi-repository workspace

## Workspace architecture

This workspace contains three connected repositories that form one platform. Check API contracts, shared data models, authentication and publication behavior across relevant repositories before proposing a change.

- `E:\TheFinch-Website-API-2026` — Backend: Node.js, TypeScript, REST API, Prisma and MySQL. Owns database models, authentication and business logic.
- `E:\TheFinch-Website-FrontEnd` — Frontend: Next.js, TypeScript and Tailwind CSS. Owns the customer-facing website and public blog presentation.
- `E:\TheFinch-Website-Super-Admin-2026` — Super Admin: Next.js, TypeScript, Tailwind CSS and Puck. Owns internal administration, CMS editing and global settings.

## Cross-repository rules

1. **End-to-end consistency.** When an API endpoint, request payload, database schema, authentication contract or published content model changes here, identify and update the corresponding API calls and types in the relevant frontend and Super Admin repositories.
2. **Scoped context.** Search and edit only repositories required by the current task. Do not make unrelated cross-repository changes.
<!-- 3. **Environment and secrets.** Never read, modify or expose `.env` files in any repository. -->
4. **Code style.** Follow each repository’s existing folder structure, linting, type-checking and state-management patterns.
