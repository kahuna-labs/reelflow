import { hash } from "argon2";
import type { MultipartFile } from "@fastify/multipart";
import { QueryClient, QueryClientProvider, QueryObserver, useMutation, useQuery } from "@tanstack/react-query";
import Database from "better-sqlite3";
import type { FastifyInstance, FastifyReply, FastifyRequest, RouteGenericInterface } from "fastify";
import type { KonvaEventObject } from "konva/lib/Node";
import { Layer, Rect, Stage, Text } from "react-konva";
import { createRoot } from "react-dom/client";
import { useForm } from "react-hook-form";
import { BrowserRouter, useNavigate } from "react-router-dom";
import { create } from "zustand";
import { createStore } from "zustand/vanilla";
import * as yauzl from "yauzl";

const importedBrowserSymbols = {
  BrowserRouter,
  Layer,
  QueryClient,
  QueryClientProvider,
  QueryObserver,
  Rect,
  Stage,
  Text,
  create,
  createRoot,
  createStore,
  useForm,
  useMutation,
  useNavigate,
  useQuery,
};

const importedServerSymbols = {
  Database,
  hash,
  openArchive: yauzl.open,
};

type BrowserTypes = {
  canvasEvent: KonvaEventObject<PointerEvent>;
};

type ServerTypes = {
  multipart: MultipartFile;
  instance: FastifyInstance;
  request: FastifyRequest<{ Params: { project_id: string } }>;
  reply: FastifyReply;
  route: RouteGenericInterface;
};

void importedBrowserSymbols;
void importedServerSymbols;
void (undefined as unknown as BrowserTypes);
void (undefined as unknown as ServerTypes);
