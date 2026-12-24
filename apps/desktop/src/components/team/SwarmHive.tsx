import { useEffect, useRef, useState } from 'react';
import { shouldReduceMotion } from '@/lib/gsapMotion';
import { cn } from '@/lib/utils';
import type { TeamTask } from '@/types/team';
import { HiveScene, type HiveShape } from './hiveScene';
import { sessionActivity } from './teamModel';

interface SwarmHiveProps {
  tasks: TeamTask[];
  shape: HiveShape;
  /** The task whose conversation is open. */
  currentId?: string;
  onHover?: (task: TeamTask | null) => void;
  /** Whether a cell can be opened. */
  canPick?: (task: TeamTask) => boolean;
  onPick?: (task: TeamTask) => void;
  className?: string;
}

/** The swarm's honeycomb. The board lists the same tasks for keyboard and screen reader. */
export function SwarmHive({ tasks, shape, currentId, onHover, canPick, onPick, className }: SwarmHiveProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const scene = useRef<HiveScene | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const over = tasks.find((task) => task.id === overId) ?? null;

  useEffect(() => {
    const surface = canvas.current!;
    const hive = new HiveScene(surface, shape, shouldReduceMotion());
    scene.current = hive;
    const fit = () => hive.resize(surface.clientWidth, surface.clientHeight);
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(surface);
    return () => {
      observer.disconnect();
      hive.destroy();
    };
  }, [shape]);

  useEffect(() => {
    scene.current?.setCells(tasks.map((task) => ({
      id: task.id,
      status: task.status,
      asking: Boolean(task.worker && sessionActivity(task.worker) === 'approval'),
    })), currentId ?? null);
  }, [currentId, shape, tasks]);

  const point = (event: React.PointerEvent | React.MouseEvent) => {
    const box = canvas.current!.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const hover = (id: string | null) => {
    if (id === overId) return;
    setOverId(id);
    onHover?.(tasks.find((task) => task.id === id) ?? null);
  };
  return (
    <canvas
      ref={canvas}
      aria-hidden
      data-testid="swarm-hive"
      className={cn('block', over && canPick?.(over) && 'cursor-pointer', className)}
      onPointerMove={(event) => hover(scene.current?.setPointer(point(event)) ?? null)}
      onPointerLeave={() => {
        scene.current?.setPointer(null);
        hover(null);
      }}
      onClick={(event) => {
        const id = scene.current?.cellAt(point(event));
        const task = tasks.find((item) => item.id === id);
        if (task && canPick?.(task)) onPick?.(task);
      }}
    />
  );
}
