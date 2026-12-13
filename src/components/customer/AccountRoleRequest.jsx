import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { BriefcaseBusiness, ArrowRight, ShieldCheck } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import AddressAutocompleteField from '../common/AddressAutocompleteField';

export default function AccountRoleRequest({ onNotice }) {
  const { currentUser, applyForRole, switchRole } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState('other-services');
  const [categoryName, setCategoryName] = useState('Other Services');
  const [proposedServiceName, setProposedServiceName] = useState('');
  const [location, setLocation] = useState(currentUser?.location || '');
  const [coords, setCoords] = useState(currentUser?.coords || null);
  const [nicNumber, setNicNumber] = useState('');
  const [operatingMode, setOperatingMode] = useState('mobile');
  const [nsnNumber, setNsnNumber] = useState('');
  const [busy, setBusy] = useState(false);

  const roles = currentUser?.roles || (currentUser ? [currentUser.accountType] : []);
  const applications = currentUser?.roleApplications || {};

  if (!currentUser) return null;

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    try {
      const details = {
        category,
        categoryName: category === '__new__' ? proposedServiceName.trim() : categoryName,
        proposedServiceName: proposedServiceName.trim() || null,
        location,
        coords,
        nicNumber,
        operatingMode,
        nsnNumber
      };
      await applyForRole('provider', details);
      onNotice?.('Provider role application sent for Admin approval.');
      setOpen(false);
    } catch (error) {
      onNotice?.(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function openRole(nextRole) {
    try {
      await switchRole(nextRole);
      navigate(nextRole === 'provider' ? '/provider' : '/');
    } catch (error) {
      onNotice?.(error.message);
    }
  }

  return <section style={{margin:'14px auto',maxWidth:1100,padding:'0 20px'}}>
    <div style={{display:'flex',gap:8,flexWrap:'wrap',alignItems:'center'}}>
      {roles.includes('provider') && currentUser.accountType !== 'provider' && <button className="sign-in" onClick={()=>openRole('provider')}><BriefcaseBusiness size={14}/> Open Provider app</button>}
      {applications.provider?.status === 'pending' && <span style={{fontSize:12,color:'#8a5a12'}}>Provider role application pending Admin review</span>}
      {!roles.includes('provider') && <button className="sign-in" onClick={()=>setOpen(v=>!v)}><ShieldCheck size={14}/> Apply as Service Provider</button>}
    </div>
    {open && <form onSubmit={submit} style={{marginTop:14,background:'var(--surface-primary, #fff)',border:'1px solid var(--border-subtle, #e5ebe2)',borderRadius:14,padding:18,display:'grid',gap:12}}>
      <div><b style={{color:'var(--text-primary, #173b2f)'}}>Become a Service Provider on ARY</b><p style={{fontSize:12,color:'var(--text-muted, #647368)',margin:'4px 0'}}>Your Customer access stays active. Service Provider access starts after Admin approval.</p></div>
      <label style={{display:'grid',gap:5,fontSize:13}}>Service category<select value={category} onChange={e=>{setCategory(e.target.value);setCategoryName(e.target.selectedOptions[0].text);}} style={{padding:10,border:'1px solid var(--border-subtle, #dce2d9)',borderRadius:8}}><option value="electrical-repair">Electrical Repair</option><option value="plumbing">Plumbing</option><option value="food-shops">Food Shops</option><option value="grocery-products">Grocery Products</option><option value="other-services">Other Services</option><option value="__new__">+ Propose New Service / Category</option></select></label>
      <label style={{display:'grid',gap:5,fontSize:13}}>{category === '__new__' ? 'New Service Name *' : 'Propose New Service (Optional)'}<input required={category === '__new__'} value={proposedServiceName} onChange={e=>setProposedServiceName(e.target.value)} placeholder="e.g. CCTV Installation, Pest Control" style={{padding:10,border:'1px solid var(--border-subtle, #dce2d9)',borderRadius:8}}/></label>
      <AddressAutocompleteField
        label="Business / service address"
        required={true}
        value={location}
        initialCoords={coords}
        onChange={val => {
          setLocation(val);
          if (!String(val || '').trim()) setCoords(null);
        }}
        onSelectLocation={({ address, coords: nextCoords }) => {
          setLocation(address);
          setCoords(nextCoords);
        }}
        placeholder="Search town, district, or pick on map"
      />
      <label style={{display:'grid',gap:5,fontSize:13}}>NIC number<input required value={nicNumber} onChange={e=>setNicNumber(e.target.value)} placeholder="951234567V or 199512345678" style={{padding:10,border:'1px solid var(--border-subtle, #dce2d9)',borderRadius:8}}/></label>
      <label style={{display:'grid',gap:5,fontSize:13}}>Operating mode<select value={operatingMode} onChange={e=>setOperatingMode(e.target.value)} style={{padding:10,border:'1px solid var(--border-subtle, #dce2d9)',borderRadius:8}}><option value="shop">Shop-based</option><option value="online">Online</option><option value="mobile">Mobile / On-location</option></select></label>
      <label style={{display:'grid',gap:5,fontSize:13}}>Business Reg (BRN) / National Skills / Trade License (NSN) (Optional)<input value={nsnNumber} onChange={e=>setNsnNumber(e.target.value)} placeholder="Optional — BRN, NVQ or Trade Reg No" style={{padding:10,border:'1px solid var(--border-subtle, #dce2d9)',borderRadius:8}}/></label>
      <div style={{display:'flex',justifyContent:'flex-end',gap:8}}><button type="button" className="sign-in" onClick={()=>setOpen(false)}>Cancel</button><button type="submit" className="register-nav-btn" disabled={busy}>{busy?'Submitting…':'Submit for Admin approval'} <ArrowRight size={14}/></button></div>
    </form>}
  </section>;
}
