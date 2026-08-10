import React, { useEffect, useState, useCallback } from 'react';
import { api } from '../api.js';
import AdminPanel from '../components/AdminPanel.jsx';

export default function Dashboard({ user, onLogout }) {
  const isAdmin = user.role === 'Admin';

  const [materials, setMaterials] = useState([]);
  const [molds, setMolds] = useState([]);
  const [products, setProducts] = useState([]);
  const [selectedProduct, setSelectedProduct] = useState('');
  const [qty, setQty] = useState(1);
  const [message, setMessage] = useState(null); // { type: 'success'|'error', text }
  const [submitting, setSubmitting] = useState(false);

  const refresh = useCallback(async () => {
    const [m, d, p] = await Promise.all([api.getMaterials(), api.getMolds(), api.getProducts()]);
    setMaterials(m);
    setMolds(d);
    setProducts(p);
    if (!selectedProduct && p.length) setSelectedProduct(String(p[0].id));
  }, [selectedProduct]);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 4000); // 簡易輪詢，讓畫面反映其他產線/使用者造成的變化
    return () => clearInterval(timer);
  }, [refresh]);

  async function handleProduce(e) {
    e.preventDefault();
    setMessage(null);
    setSubmitting(true);
    try {
      const result = await api.createOrder(Number(selectedProduct), Number(qty));
      setMessage({ type: 'success', text: `生產成功：${result.product.name} +${qty}` });
      await refresh();
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="dashboard">
      <header>
        <div>
          <h1>WMS+MES 廠內系統</h1>
          <span className="badge" data-testid="user-role">{user.username}（{user.role}）</span>
        </div>
        <button className="secondary" onClick={onLogout}>登出</button>
      </header>

      <section className="panel">
        <h2>發起生產工單</h2>
        <form className="order-form" onSubmit={handleProduce}>
          <select
            data-testid="product-select"
            value={selectedProduct}
            onChange={(e) => setSelectedProduct(e.target.value)}
          >
            {products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}（{p.material_name} + {p.mold_name}）— 現有 {p.quantity}
              </option>
            ))}
          </select>
          <input
            data-testid="qty-input"
            type="number"
            min="1"
            value={qty}
            onChange={(e) => setQty(e.target.value)}
          />
          <button data-testid="produce-btn" type="submit" disabled={submitting || !selectedProduct}>
            {submitting ? '處理中…' : '發起生產'}
          </button>
        </form>
        {message && (
          <div className={`msg ${message.type}`} data-testid="order-message">
            {message.text}
          </div>
        )}
      </section>

      <section className="panel">
        <h2>材料庫存</h2>
        <table data-testid="materials-table">
          <thead>
            <tr><th>材料</th><th>庫存數量</th>{isAdmin && <th>調整</th>}</tr>
          </thead>
          <tbody>
            {materials.map((m) => (
              <tr key={m.id} data-testid={`material-row-${m.name}`}>
                <td>{m.name}</td>
                <td data-testid={`material-qty-${m.name}`}>{m.quantity}</td>
                {isAdmin && (
                  <td>
                    <AdjustQty material={m} onDone={refresh} />
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="panel">
        <h2>模具狀態</h2>
        <table data-testid="molds-table">
          <thead>
            <tr><th>模具</th><th>狀態</th>{isAdmin && <th>操作</th>}</tr>
          </thead>
          <tbody>
            {molds.map((d) => (
              <tr key={d.id}>
                <td>{d.name}</td>
                <td data-testid={`mold-status-${d.name}`}>
                  <span className={`status-pill ${d.status === 'In_Use' ? 'busy' : 'idle'}`}>
                    {d.status === 'In_Use' ? '使用中' : '閒置'}
                  </span>
                </td>
                {isAdmin && (
                  <td>
                    <button
                      className="secondary"
                      disabled={d.status !== 'In_Use'}
                      onClick={() => api.releaseMold(d.id).then(refresh)}
                    >
                      手動釋放
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="panel">
        <h2>產品庫存（材料 × 模具 排列組合，共 {products.length} 種）</h2>
        <table>
          <thead><tr><th>產品</th><th>材料</th><th>模具</th><th>庫存</th></tr></thead>
          <tbody>
            {products.map((p) => (
              <tr key={p.id}>
                <td>{p.name}</td>
                <td>{p.material_name}</td>
                <td>{p.mold_name}</td>
                <td>{p.quantity}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {isAdmin && <AdminPanel onChanged={refresh} />}
    </div>
  );
}

function AdjustQty({ material, onDone }) {
  const [value, setValue] = useState(material.quantity);
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    try {
      await api.updateMaterial(material.id, Number(value));
      onDone();
    } catch (err) {
      alert(err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <span className="inline-edit">
      <input type="number" min="0" value={value} onChange={(e) => setValue(e.target.value)} />
      <button className="secondary" disabled={saving} onClick={save}>更新</button>
    </span>
  );
}
