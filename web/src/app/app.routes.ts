import { Routes } from '@angular/router';

export const routes: Routes = [
  { path: '', loadComponent: () => import('./pages/projects').then((m) => m.ProjectsPage), title: 'Projects' },
  { path: 'p/:projectId/files', loadComponent: () => import('./pages/files').then((m) => m.FilesPage), title: 'Files' },
  { path: 'p/:projectId/app', loadComponent: () => import('./app-surface/app-page').then((m) => m.AppPage), title: 'App' },
  { path: 'p/:projectId/github', loadComponent: () => import('./github/github-page').then((m) => m.GitHubPage), title: 'GitHub' },
  { path: 'p/:projectId/map', loadComponent: () => import('./map/map-page').then((m) => m.MapPage), title: 'Map' },
  { path: 'p/:projectId', loadComponent: () => import('./pages/project').then((m) => m.ProjectPage) },
  { path: 'c/:chatId', loadComponent: () => import('./pages/chat').then((m) => m.ChatPage) },
  { path: 'usage', loadComponent: () => import('./pages/usage').then((m) => m.UsagePage), title: 'Usage' },
  { path: 'help', loadComponent: () => import('./pages/help').then((m) => m.HelpPage), title: 'Help' },
  { path: '**', redirectTo: '' },
];
