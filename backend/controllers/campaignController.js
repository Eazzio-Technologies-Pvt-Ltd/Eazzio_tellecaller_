const db = require('../config/database');

// Create a new campaign
exports.createCampaign = async (req, res) => {
  const { name, description } = req.body;
  const createdBy = req.user.id;

  if (!name) {
    return res.status(400).json({ error: 'Campaign name is required.' });
  }

  try {
    // 1. Get company plan type from master DB
    let planType = 'monthly';
    if (req.user.companyRegNum) {
      const compRes = await db.queryMain('SELECT plan_type FROM companies WHERE reg_num = $1', [req.user.companyRegNum]);
      if (compRes.rows.length > 0) {
        planType = compRes.rows[0].plan_type || 'monthly';
      }
    }

    // 2. Count existing campaigns in the tenant DB
    const countRes = await db.query('SELECT COUNT(*) FROM campaigns');
    const currentCampaignsCount = parseInt(countRes.rows[0].count) || 0;

    // 3. Enforce plan limits (Basic: 10, Starter: 30)
    if (planType === 'basic' && currentCampaignsCount >= 10) {
      return res.status(403).json({ 
        error: 'Campaign limit reached. Basic plan is limited to 10 campaigns. Please upgrade your subscription.' 
      });
    }

    if (planType === 'starter' && currentCampaignsCount >= 30) {
      return res.status(403).json({ 
        error: 'Campaign limit reached. Starter plan is limited to 30 campaigns. Please upgrade your subscription.' 
      });
    }

    const result = await db.query(
      'INSERT INTO campaigns (name, description, status, created_by) VALUES ($1, $2, $3, $4) RETURNING *',
      [name, description, 'pending', createdBy]
    );
    res.status(201).json(result.rows[0]);
  } catch (error) {
    console.error('Create campaign error:', error);
    res.status(500).json({ error: 'Server error creating campaign.' });
  }
};

// Get all campaigns with progress details
exports.listCampaigns = async (req, res) => {
  try {
    // Get campaigns and sub-select details
    const result = await db.query(`
      SELECT 
        c.*,
        COUNT(con.id) as total_contacts,
        COUNT(CASE WHEN con.status = 'connected' OR con.status = 'completed' THEN 1 END) as completed_contacts,
        COUNT(CASE WHEN con.status = 'pending' THEN 1 END) as pending_contacts,
        COUNT(CASE WHEN con.status = 'missed' THEN 1 END) as missed_contacts
      FROM campaigns c
      LEFT JOIN contacts con ON c.id = con.campaign_id
      GROUP BY c.id
      ORDER BY c.id DESC
    `);
    
    res.json(result.rows);
  } catch (error) {
    console.error('List campaigns error:', error);
    res.status(500).json({ error: 'Server error listing campaigns.' });
  }
};

// Update Campaign Status
exports.updateCampaignStatus = async (req, res) => {
  const { campaignId } = req.params;
  const { status } = req.body;

  const validStatuses = ['pending', 'active', 'paused', 'completed'];
  if (!validStatuses.includes(status)) {
    return res.status(400).json({ error: 'Invalid campaign status.' });
  }

  try {


    const result = await db.query(
      'UPDATE campaigns SET status = $1 WHERE id = $2 RETURNING *',
      [status, campaignId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Campaign not found.' });
    }

    if (status === 'completed') {
      await db.query(
        'UPDATE contacts SET assigned_to = NULL WHERE campaign_id = $1',
        [campaignId]
      );
    }

    res.json(result.rows[0]);
  } catch (error) {
    console.error('Update campaign status error:', error);
    res.status(500).json({ error: 'Server error updating campaign.' });
  }
};

// Upload Voice Broadcast Audio File removed

// Delete Campaign and all associated data
exports.deleteCampaign = async (req, res) => {
  const { campaignId } = req.params;

  try {
    const campaignResult = await db.query('SELECT * FROM campaigns WHERE id = $1', [campaignId]);
    if (campaignResult.rows.length === 0) {
      return res.status(404).json({ error: 'Campaign not found.' });
    }

    // 1. Fetch associated contacts to delete their call logs first
    const contactsRes = await db.query('SELECT id FROM contacts WHERE campaign_id = $1', [campaignId]);
    const contactIds = contactsRes.rows.map(r => r.id);
    
    if (contactIds.length > 0) {
      // Delete call logs associated with these contacts
      const placeholders = contactIds.map((_, index) => `$${index + 1}`).join(',');
      await db.query(`DELETE FROM call_logs WHERE contact_id IN (${placeholders})`, contactIds);
      // Delete contacts
      await db.query('DELETE FROM contacts WHERE campaign_id = $1', [campaignId]);
    }

    // Reset contacts ID sequence to 1 if no contacts remain
    try {
      const countRes = await db.query('SELECT COUNT(*) AS cnt FROM contacts');
      if (parseInt(countRes.rows[0]?.cnt || 0, 10) === 0) {
        await db.query("SELECT setval(pg_get_serial_sequence('contacts', 'id'), 1, false)");
      }
    } catch (seqErr) {
      console.error('Reset contacts sequence error:', seqErr.message);
    }

    // 3. Delete the campaign itself
    await db.query('DELETE FROM campaigns WHERE id = $1', [campaignId]);

    res.json({ message: 'Campaign and all associated data deleted successfully.' });
  } catch (error) {
    console.error('Delete campaign error:', error);
    res.status(500).json({ error: 'Server error deleting campaign.' });
  }
};
