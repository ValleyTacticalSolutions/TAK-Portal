# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
- **Global admins** run a county, regional or state TAK program: they manage every agency, server settings, integrations, certificates and the CloudTAK/ATAK plugin catalogs.
- **Agency admins** at fire, law enforcement, EMS, emergency management and SAR agencies manage their own agency's users, groups / channels and templates.
- **End users** reach a few public pages: request access, set up my device (enrollment QR), locator share links and MOU signing.

The usage scene is field-heavy: phones and tablets during incidents matter as much as a desktop in an office. Typical jobs under pressure: create or enroll a responder, reset or disable an account, hand out an enrollment QR, stand up a mutual-aid deployment, patch groups / channels, locate a person.

## Product Purpose
TAK Portal is a self-hosted Docker app that sits between Authentik (identity) and TAK Server (situational awareness). It gives public-safety and government agencies one admin UI for user and certificate lifecycle, agency, group / channel and template administration, client enrollment and device setup, and operational features (mutual aid, data sync, data packages, channel patching, locate, MOU, live map, plugin catalogs). Success: an admin finishes the task quickly and correctly, on whatever device is at hand, without touching Authentik or TAK Server directly.

## Positioning
The admin layer purpose-built for TAK on Authentik: agency-scoped administration (agency admins see only their agency), TAK-native concepts (callsigns, groups / channels, data packages, ATAK/iTAK/CloudTAK clients, certificate enrollment) and operational incident features in the same tool. Deployed with InfraTAK or onto existing stacks. Free and AGPL-3.0.

## Operating Context
- Runs behind Caddy + Authentik forward auth; roles come from Authentik group names.
- Each install is branded by its operator: logo, server name/abbreviation, custom primary button color and site font, default theme.
- Used by state, local and federal agencies; a beta channel (`main`) ships to opted-in installs on every push.

## Capabilities and Constraints
- Server-rendered EJS views with one shared stylesheet (`public/styles.css`) and page scripts in `public/`; the live map is a separate bundle.
- Three themes must keep working: dark (default), dark-blue and light. Operator branding (logo, primary button color, site font) must always win over the defaults.
- Current page names, labels and copy are kept; visual changes only, unless Justin approves copy changes.
- Pages must work on phones (existing breakpoints around 990px and 640px).

## Brand Commitments
- Product name "TAK Portal"; the visible portal title is "<SERVER_NAME> Portal" per install.
- Operator-supplied logo, primary color and font override the house style.

## Evidence on Hand
- Real deployments at state, local and federal agencies (no named customers on hand; don't invent any).
- No testimonials, metrics or case studies to cite.

## Product Principles
1. Speed under pressure: the common task is the obvious one, reachable in few taps on a phone.
2. Clarity over decoration: status, scope (which agency) and consequences (disable, delete, revoke) are unmistakable.
3. The operator's brand, not ours: house style is a neutral frame that takes any logo, color and font.
4. Same tool on every device: phone layouts are first-class, not shrunk desktop.

## Accessibility & Inclusion
No formal standard required. Keep strong contrast (readable in sunlight on a phone), full keyboard use and touch-sized targets.
