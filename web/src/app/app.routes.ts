import { Routes } from '@angular/router';

export const routes: Routes = [
  { path: '', loadComponent: () => import('./pages/overview').then((m) => m.OverviewPage), title: 'schematic' },
  { path: 'projects', loadComponent: () => import('./pages/projects').then((m) => m.ProjectsPage), title: 'Projects' },
  { path: 'p/:projectId/map', redirectTo: 'p/:projectId/schema' },
  { path: 'p/:projectId/app', redirectTo: 'p/:projectId' },
  { path: 'p/:projectId', loadComponent: () => import('./pages/project').then((m) => m.ProjectPage) },
  { path: 'p/:projectId/:view', loadComponent: () => import('./pages/project').then((m) => m.ProjectPage) },
  { path: 'c/:chatId', loadComponent: () => import('./workbench/workflow-page').then((m) => m.WorkflowPage) },
  { path: 'c/:chatId/:view', loadComponent: () => import('./workbench/workflow-page').then((m) => m.WorkflowPage) },
  { path: 'usage', loadComponent: () => import('./pages/usage').then((m) => m.UsagePage), title: 'Usage' },
  { path: 'skills', loadComponent: () => import('./pages/skills').then((m) => m.SkillsPage), title: 'Skills' },
  { path: 'settings', loadComponent: () => import('./pages/settings').then((m) => m.SettingsPage), title: 'Settings' },
  { path: 'help', loadComponent: () => import('./pages/help').then((m) => m.HelpPage), title: 'Help' },
  { path: '**', redirectTo: '' },
];
