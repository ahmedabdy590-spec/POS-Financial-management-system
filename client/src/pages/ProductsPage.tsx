import { useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Empty, ErrorBanner, Modal, PageHeader, Spinner, useAsync } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { api, qs } from '../lib/api';
import { formatMoney } from '../lib/format';
import type { Category, Product, Supplier } from '../lib/types';

type FormState = {
  sku: string; name: string; barcode: string; price: string; cost: string;
  stock: string; lowStockLevel: string; categoryId: string; supplierId: string; taxExempt: boolean;
};
const blank: FormState = { sku: '', name: '', barcode: '', price: '', cost: '', stock: '0', lowStockLevel: '5', categoryId: '', supplierId: '', taxExempt: false };

export function ProductsPage() {
  const { hasRole } = useAuth();
  const canEdit = hasRole('OWNER', 'MANAGER');
  const [params] = useSearchParams();
  const [search, setSearch] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [lowStock, setLowStock] = useState(params.get('lowStock') === 'true');
  const [editing, setEditing] = useState<Product | 'new' | null>(null);
  const [adjusting, setAdjusting] = useState<Product | null>(null);
  const [newCategory, setNewCategory] = useState('');

  const categories = useAsync(() => api<Category[]>('/categories'), []);
  const suppliers = useAsync(() => (canEdit ? api<Supplier[]>('/purchasing/suppliers') : Promise.resolve([])), [canEdit]);
  const products = useAsync(
    () => api<Product[]>(`/products${qs({ search: search.trim(), categoryId, lowStock: lowStock || undefined, includeInactive: canEdit || undefined })}`),
    [search, categoryId, lowStock, canEdit],
  );

  const addCategory = async (e: FormEvent) => {
    e.preventDefault();
    if (!newCategory.trim()) return;
    await api('/categories', { method: 'POST', body: { name: newCategory.trim() } }).catch((err: Error) => alert(err.message));
    setNewCategory('');
    categories.reload();
  };

  return (
    <>
      <PageHeader
        title="Products"
        subtitle="Catalogue, prices and stock levels"
        actions={canEdit && <button className="btn btn-primary" onClick={() => setEditing('new')}>Add product</button>}
      />
      <div className="row filters">
        <input type="search" placeholder="Search name, SKU or barcode…" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} aria-label="Category">
          <option value="">All categories</option>
          {categories.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <label className="check"><input type="checkbox" checked={lowStock} onChange={(e) => setLowStock(e.target.checked)} /> Low stock only</label>
        {canEdit && (
          <form className="row" onSubmit={addCategory}>
            <input placeholder="New category" value={newCategory} onChange={(e) => setNewCategory(e.target.value)} />
            <button className="btn btn-ghost">Add category</button>
          </form>
        )}
      </div>
      <ErrorBanner error={products.error} onRetry={products.reload} />
      {products.loading && !products.data ? (
        <Spinner />
      ) : products.data?.length === 0 ? (
        <Empty title="No products">{canEdit ? 'Add your first product to start selling.' : 'Ask a manager to add products.'}</Empty>
      ) : (
        <div className="card table-wrap">
          <table>
            <thead>
              <tr>
                <th>Product</th><th>Category</th><th className="num">Price</th>
                {canEdit && <th className="num">Cost</th>}
                <th className="num">Stock</th>{canEdit && <th />}
              </tr>
            </thead>
            <tbody>
              {products.data?.map((p) => (
                <tr key={p.id} className={p.isActive ? '' : 'inactive'}>
                  <td><strong>{p.name}</strong><br /><small className="muted">{p.sku}{p.taxExempt ? ' · VAT exempt' : ''}{p.supplier ? ` · ${p.supplier.name}` : ''}{p.isActive ? '' : ' · inactive'}</small></td>
                  <td>{p.category?.name ?? '—'}</td>
                  <td className="num">{formatMoney(p.price)}</td>
                  {canEdit && <td className="num">{formatMoney(p.cost)}</td>}
                  <td className="num"><span className={`badge ${p.stock <= p.lowStockLevel ? 'badge-warn' : ''}`}>{p.stock}</span></td>
                  {canEdit && (
                    <td className="actions">
                      <button className="btn btn-ghost btn-sm" onClick={() => setAdjusting(p)}>Stock</button>
                      <button className="btn btn-ghost btn-sm" onClick={() => setEditing(p)}>Edit</button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && (
        <ProductForm
          product={editing === 'new' ? null : editing}
          categories={categories.data ?? []}
          suppliers={suppliers.data ?? []}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); products.reload(); }}
        />
      )}
      {adjusting && (
        <StockForm product={adjusting} onClose={() => setAdjusting(null)} onSaved={() => { setAdjusting(null); products.reload(); }} />
      )}
    </>
  );
}

function ProductForm({ product, categories, suppliers, onClose, onSaved }: { product: Product | null; categories: Category[]; suppliers: Supplier[]; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState<FormState>(
    product
      ? { sku: product.sku, name: product.name, barcode: product.barcode ?? '', price: product.price, cost: product.cost, stock: String(product.stock), lowStockLevel: String(product.lowStockLevel), categoryId: product.categoryId ?? '', supplierId: product.supplierId ?? '', taxExempt: product.taxExempt }
      : blank,
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof FormState) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm({ ...form, [k]: e.target.value });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const body: Record<string, unknown> = {
      sku: form.sku.trim(), name: form.name.trim(), price: form.price, cost: form.cost,
      lowStockLevel: Number(form.lowStockLevel),
      ...(form.barcode.trim() ? { barcode: form.barcode.trim() } : {}),
      ...(form.categoryId ? { categoryId: form.categoryId } : {}),
      ...(form.supplierId ? { supplierId: form.supplierId } : {}),
      taxExempt: form.taxExempt,
    };
    try {
      if (product) await api(`/products/${product.id}`, { method: 'PATCH', body });
      else await api('/products', { method: 'POST', body: { ...body, stock: Number(form.stock) } });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const toggleActive = async () => {
    if (!product) return;
    await api(`/products/${product.id}`, { method: 'PATCH', body: { isActive: !product.isActive } }).catch((err: Error) => setError(err.message));
    onSaved();
  };

  return (
    <Modal title={product ? `Edit ${product.name}` : 'Add product'} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <ErrorBanner error={error} />
        <div className="grid-2">
          <label>SKU<input value={form.sku} onChange={set('sku')} required minLength={2} /></label>
          <label>Barcode (optional)<input value={form.barcode} onChange={set('barcode')} /></label>
        </div>
        <label>Name<input value={form.name} onChange={set('name')} required minLength={2} /></label>
        <div className="grid-2">
          <label>Selling price (VAT incl.)<input inputMode="decimal" pattern="\d+(\.\d{1,2})?" value={form.price} onChange={set('price')} required /></label>
          <label>Cost price (excl. VAT)<input inputMode="decimal" pattern="\d+(\.\d{1,2})?" value={form.cost} onChange={set('cost')} required disabled={!!product && product.stock > 0} title={product && product.stock > 0 ? 'Average cost updates from goods received notes' : undefined} /></label>
        </div>
        <div className="grid-2">
          {!product && <label>Opening stock<input type="number" min={0} value={form.stock} onChange={set('stock')} /></label>}
          <label>Low-stock alert at<input type="number" min={0} value={form.lowStockLevel} onChange={set('lowStockLevel')} /></label>
          <label>Category
            <select value={form.categoryId} onChange={set('categoryId')}>
              <option value="">None</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
        </div>
        <div className="grid-2">
          <label>Main supplier
            <select value={form.supplierId} onChange={set('supplierId')}>
              <option value="">None</option>
              {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
          <label className="check">
            <input type="checkbox" checked={form.taxExempt} onChange={(e) => setForm({ ...form, taxExempt: e.target.checked })} />
            VAT exempt / zero-rated
          </label>
        </div>
        {product && <p className="muted small">Stock arrives through Purchasing (goods received). Use Stock here only for count corrections and damage. Cost is the weighted average from deliveries.</p>}
        <div className="row">
          <button className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
          {product && <button type="button" className="btn btn-ghost" onClick={toggleActive}>{product.isActive ? 'Deactivate' : 'Reactivate'}</button>}
        </div>
      </form>
    </Modal>
  );
}

function StockForm({ product, onClose, onSaved }: { product: Product; onClose: () => void; onSaved: () => void }) {
  const type = 'ADJUSTMENT';
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api('/inventory/adjustments', { method: 'POST', body: { productId: product.id, type, quantity: Number(quantity), reason } });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <Modal title={`Stock: ${product.name}`} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <p className="muted">Current stock: <strong>{product.stock}</strong></p>
        <ErrorBanner error={error} />
        <p className="muted small">Count corrections only: + for stock found, − for lost or damaged. It is posted to the ledger at average cost. Deliveries go through Purchasing, returns through Sales.</p>
        <label>Quantity (use − to remove)<input type="number" value={quantity} onChange={(e) => setQuantity(e.target.value)} required /></label>
        <label>Reason<input value={reason} onChange={(e) => setReason(e.target.value)} required minLength={3} placeholder="e.g. Stock take 12 Dec / dropped and broken" /></label>
        <button className="btn btn-primary">Record</button>
      </form>
    </Modal>
  );
}
