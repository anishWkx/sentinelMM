import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import type { OrderBookSnapshot } from '../types/engine';

interface LiquidityLandscape3DProps {
  readonly book: OrderBookSnapshot;
  readonly tickSize: number;
}

interface BarMetadata {
  readonly side: 'BID' | 'ASK';
  readonly priceTicks: number;
  readonly totalQtyLots: number;
  readonly orderCount: number;
}

/**
 * Interactive 3D Order Book Liquidity Landscape powered by Three.js.
 * Maps actual live Bid/Ask depth levels across price-distance, side, and lot volume
 * with precision edge wireframes, drag rotation, wheel zoom, and hover inspection.
 */
export const LiquidityLandscape3D: React.FC<LiquidityLandscape3DProps> = ({
  book,
  tickSize,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [hovered, setHovered] = useState<BarMetadata | null>(null);

  useEffect(() => {
    const container = mountRef.current;
    if (container === null) return;

    const width = Math.max(320, container.clientWidth);
    const height = 290;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#191113');
    scene.fog = new THREE.Fog('#191113', 18, 34);

    const camera = new THREE.PerspectiveCamera(40, width / height, 0.1, 100);
    let theta = 0.52;
    let phi = 0.68;
    let radius = 15.5;

    const updateCamera = () => {
      camera.position.set(
        radius * Math.sin(theta) * Math.cos(phi),
        radius * Math.sin(phi) + 1.4,
        radius * Math.cos(theta) * Math.cos(phi),
      );
      camera.lookAt(0, 1.1, 0);
    };
    updateCamera();

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const ambient = new THREE.AmbientLight(0xe9dfd2, 0.68);
    scene.add(ambient);
    const keyLight = new THREE.DirectionalLight(0xd5bd96, 1.05);
    keyLight.position.set(8, 15, 10);
    scene.add(keyLight);
    const rimLight = new THREE.DirectionalLight(0x9e6a70, 0.45);
    rimLight.position.set(-10, 6, -8);
    scene.add(rimLight);

    const grid = new THREE.GridHelper(16, 16, 0x9e6a70, 0x302125);
    scene.add(grid);

    const disposables: Array<{ dispose: () => void }> = [];
    const meshes: THREE.Mesh[] = [];
    const metaByUuid = new Map<string, BarMetadata>();

    const allLevels = [
      ...book.bids.map((l) => ({ ...l, side: 'BID' as const })),
      ...book.asks.map((l) => ({ ...l, side: 'ASK' as const })),
    ];
    const maxQty = Math.max(1, ...allLevels.map((l) => l.totalQtyLots));
    const mid = book.midPriceTicks ?? book.bestBidTicks ?? book.bestAskTicks ?? 10_000;

    const addBars = (
      levels: typeof book.bids,
      side: 'BID' | 'ASK',
      colorHex: number,
      edgeHex: number,
      zPos: number,
    ) => {
      const mat = new THREE.MeshStandardMaterial({
        color: colorHex,
        roughness: 0.42,
        metalness: 0.18,
      });
      const edgeMat = new THREE.LineBasicMaterial({
        color: edgeHex,
        transparent: true,
        opacity: 0.65,
      });
      disposables.push(mat, edgeMat);

      levels.forEach((lvl, idx) => {
        const normH = Math.max(0.28, (lvl.totalQtyLots / maxQty) * 4.5);
        const geo = new THREE.BoxGeometry(0.62, normH, 1.15);
        const edgesGeo = new THREE.EdgesGeometry(geo);
        disposables.push(geo, edgesGeo);

        const mesh = new THREE.Mesh(geo, mat);
        const offsetX =
          side === 'BID'
            ? -Math.max(0.75, Math.min(7, (mid - lvl.priceTicks) * 0.45 + idx * 0.15))
            : Math.max(0.75, Math.min(7, (lvl.priceTicks - mid) * 0.45 + idx * 0.15));
        mesh.position.set(offsetX, normH / 2, zPos);

        const wire = new THREE.LineSegments(edgesGeo, edgeMat);
        mesh.add(wire);

        scene.add(mesh);
        meshes.push(mesh);
        metaByUuid.set(mesh.uuid, {
          side,
          priceTicks: lvl.priceTicks,
          totalQtyLots: lvl.totalQtyLots,
          orderCount: lvl.orderCount,
        });
      });
    };

    addBars(book.bids, 'BID', 0x6f846e, 0xd5bd96, -0.85);
    addBars(book.asks, 'ASK', 0xa65a62, 0xd5bd96, 0.85);

    const midGeo = new THREE.BoxGeometry(0.04, 4.6, 3.8);
    const midMat = new THREE.MeshBasicMaterial({
      color: 0xd5bd96,
      transparent: true,
      opacity: 0.42,
    });
    disposables.push(midGeo, midMat);
    const midMesh = new THREE.Mesh(midGeo, midMat);
    midMesh.position.set(0, 2.3, 0);
    scene.add(midMesh);

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let dragging = false;
    let lastX = 0;
    let lastY = 0;

    const onPointerDown = (e: PointerEvent) => {
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
    };
    const onPointerUp = () => {
      dragging = false;
    };
    const onPointerMove = (e: PointerEvent) => {
      if (dragging) {
        const dx = e.clientX - lastX;
        const dy = e.clientY - lastY;
        lastX = e.clientX;
        lastY = e.clientY;
        theta -= dx * 0.008;
        phi = Math.max(0.18, Math.min(1.35, phi + dy * 0.008));
        updateCamera();
        return;
      }

      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(meshes, false);
      if (hits.length > 0) {
        setHovered(metaByUuid.get(hits[0]!.object.uuid) ?? null);
      } else {
        setHovered(null);
      }
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      radius = Math.max(8, Math.min(28, radius + e.deltaY * 0.01));
      updateCamera();
    };

    const domEl = renderer.domElement;
    domEl.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointerup', onPointerUp);
    domEl.addEventListener('pointermove', onPointerMove);
    domEl.addEventListener('wheel', onWheel, { passive: false });

    let frameId = 0;
    const renderLoop = () => {
      renderer.render(scene, camera);
      frameId = requestAnimationFrame(renderLoop);
    };
    frameId = requestAnimationFrame(renderLoop);

    const onResize = () => {
      if (container === null) return;
      const w = Math.max(320, container.clientWidth);
      camera.aspect = w / height;
      camera.updateProjectionMatrix();
      renderer.setSize(w, height);
    };
    window.addEventListener('resize', onResize);

    return () => {
      cancelAnimationFrame(frameId);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('pointerup', onPointerUp);
      domEl.removeEventListener('pointerdown', onPointerDown);
      domEl.removeEventListener('pointermove', onPointerMove);
      domEl.removeEventListener('wheel', onWheel);
      for (const item of disposables) {
        item.dispose();
      }
      renderer.dispose();
    };
  }, [book]);

  return (
    <div className="panel">
      <div className="panel-header">
        <div>
          <h3 className="panel-title">3D Order Book Liquidity Landscape</h3>
          <div className="editorial-label" style={{ marginTop: 3 }}>
            Drag to orbit · Scroll to zoom · Hover bars to inspect depth
          </div>
        </div>
        <span className="badge badge-champagne">
          {hovered !== null
            ? `${hovered.side} ${(hovered.priceTicks * tickSize).toFixed(2)} · ${hovered.totalQtyLots} lots (${hovered.orderCount} ord)`
            : `Book: ${book.health} · ${book.bids.length} Bid / ${book.asks.length} Ask Levels`}
        </span>
      </div>
      <div
        ref={mountRef}
        style={{
          width: '100%',
          height: 290,
          borderRadius: 'var(--radius-sm)',
          overflow: 'hidden',
          border: '1px solid var(--border-subtle)',
          cursor: 'grab',
        }}
      />
    </div>
  );
};
